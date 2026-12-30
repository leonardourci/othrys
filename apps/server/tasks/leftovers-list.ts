import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { titanIds } from '#store/home-migration.ts'
import { programsInUse } from '#app/process-paths.ts'
import { loadTitan } from '#store/store.ts'
import { readSettings } from '#settings/store.ts'
import { doneSince } from '#tasks/delivery/model.ts'
import { TitanError } from '#store/errors.ts'
import { canonical, othrysHome, taskRuntimeDir } from '#store/paths.ts'
import { cleanupDeadline, cleanupMark, type CleanupMark } from './cleanup.ts'
import { keptFolder } from './cleanup-save.ts'
import { folderInUse, leftoversIn, searchLinksOnce, taskFolders } from './leftovers.ts'
import type { Card } from './model.ts'
import { findCard } from './push-rules.ts'
import { quietRunner } from './run-quietly.ts'

interface ListedLeftover {
  task: string
  path: string
  kind: string
  bytes?: number
}

function closedCards({
  titanId,
  ref,
}: {
  titanId: string
  ref?: string
}): Card[] {
  const { state } = loadTitan({ titanId })

  if (ref === undefined) {
    return Object.values(state.cards).filter(card => doneSince({ card }))
  }

  const card = findCard({
    state,
    ref,
  })

  if (!doneSince({ card })) {
    throw new TitanError({
      message: `${card.id} is not closed, so nothing of it is cleared up`,
      code: 'VALIDATION_ERROR',
      help: ['Name a task that is done or cancelled'],
    })
  }

  return [card]
}

const MARK_REASONS: Record<CleanupMark, string> = {
  'left out': 'its task is marked as left out',
  cleaned: 'already cleaned; looked at again once the task was opened and closed again',
}

function goesFrom({ card }: { card: Card }): string {
  const deadline = cleanupDeadline({
    card,
    hours: readSettings().settings.doneAfterHours,
  })

  if (deadline === undefined) {
    return 'not while the task works or waits for the owner, or doneAfterHours is off'
  }

  return deadline <= Date.now() ? 'now' : new Date(deadline).toISOString()
}

const largestFirst = <T extends ListedLeftover>({ items }: { items: T[] }): T[] => items.sort((
  left,
  right,
) => (right.bytes ?? 0) - (left.bytes ?? 0))

function unownedFolders(): (ListedLeftover & { reason: string })[] {
  const cards = titanIds().flatMap(id => Object.values(loadTitan({ titanId: id }).state.cards))
  const ownedTasks = new Set(cards.map(({ id }) => id))
  const copyPaths = cards.flatMap(({ copy }) => copy ? [copy.path] : [])
  const ownedCopies = new Set(copyPaths.map(path => canonical({ path }) ?? path))
  const unowned: (ListedLeftover & { reason: string })[] = []

  for (const name of [
    'copies',
    'runtime/tasks',
  ]) {
    const root = join(
      othrysHome(),
      name,
    )
    let entries

    try {
      entries = readdirSync(
        root,
        { withFileTypes: true },
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }

      throw error
    }

    for (const entry of entries.filter(entry => entry.isDirectory())) {
      const path = join(
        root,
        entry.name,
      )
      const owned = name === 'runtime/tasks' ? ownedTasks.has(entry.name) : ownedCopies.has(canonical({ path }) ?? path)

      if (!owned) {
        unowned.push({
          task: '',
          path,
          kind: 'unowned folder',
          reason: 'no task owns this folder; never deleted automatically',
        })
      }
    }
  }

  return unowned
}

export async function listLeftovers({
  titanId,
  task,
}: {
  titanId: string
  task?: string
}) {
  const runQuietly = quietRunner()
  const closed = closedCards({
    titanId,
    ref: task,
  }).map(card => ({
    card,
    folders: taskFolders({ card }),
  }))
  const linksTo = searchLinksOnce({ runQuietly })
  const links = await linksTo({ folders: closed.flatMap(({ folders }) => folders) })
  const programs = await programsInUse()
  const goes: (ListedLeftover & {
    from: string
    saves?: string
  })[] = []
  const stays: (ListedLeftover & { reason: string })[] = []

  for (const {
    card,
    folders,
  } of closed) {
    const from = goesFrom({ card })
    const mark = await cleanupMark({
      folder: taskRuntimeDir({ task: card.id }),
      doneAt: card.doneAt,
    })

    for (const folder of folders) {
      const inUse = folderInUse({
        titanId,
        task: card.id,
        folder,
        programs,
      })

      if (inUse) {
        stays.push({
          task: card.id,
          path: folder.path,
          kind: 'whole folder',
          reason: inUse,
        })
        continue
      }

      const found = await leftoversIn({
        folder,
        links,
        runQuietly,
        keptRoot: dirname(keptFolder({
          task: card.id,
          folder,
        })),
      })

      for (const {
        path,
        kind,
        bytes,
        keep,
        save,
      } of found) {
        const listed = {
          task: card.id,
          path,
          kind,
          bytes,
        }

        const reason = keep ?? (mark && MARK_REASONS[mark])

        if (reason) {
          stays.push({
            ...listed,
            reason,
          })
        } else {
          const steps = [from]

          if (save) {
            steps.push(save)
          }

          if (kind === 'copy') {
            steps.push('saves its work first')
          }

          goes.push({
            ...listed,
            from: steps.join(', '),
            saves: save ? keptFolder({
              task: card.id,
              folder,
            }) : undefined,
          })
        }
      }
    }
  }

  if (!task) {
    stays.push(...unownedFolders())
  }

  const total = ({ items }: { items: ListedLeftover[] }) => items.reduce(
    (
      sum,
      { bytes },
    ) => sum + (bytes ?? 0),
    0,
  )

  return {
    tasks: closed.length,
    goes: largestFirst({ items: goes }),
    goesBytes: total({ items: goes }),
    stays: largestFirst({ items: stays }),
    staysBytes: total({ items: stays }),
  }
}
