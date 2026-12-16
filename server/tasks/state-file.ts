import { finishLoading } from '#store/loading.ts'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import type { TitanState } from '#core/model.ts'
import { taskFiles } from '#store/file-home.ts'
import { replaceFile } from '#store/storage.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { findSessionsWithWorkingChild } from '#workers/activity.ts'

export const STATE_FILE = 'state.md'

// A file already written with the same text is checked on disk again only this often, so a pass that changes nothing
// makes no file calls; a deleted or edited file is put back by the next sweep or by the next change to its card.
const VERIFY_EVERY_MS = 60_000
const verifiedAt = new WeakMap<Map<string, string>, number>()

function taskStateText({
  card,
  ...context
}: Parameters<typeof taskStateLines>[0]): string {
  const lines = taskStateLines({
    card,
    ...context,
  })

  for (const item of card.branches ?? []) {
    lines.push(`branch: ${item.repository} ${item.branch}`)
  }

  if (card.copy && card.copy.state !== 'removed') {
    lines.push(`copy: ${card.copy.path}`)
  }

  return `# ${card.title}\n\n${lines.map(line => `- ${line}`).join('\n')}\n`
}

function matchesTaskState({
  path,
  text,
}: {
  path: string
  text: string
}): boolean {
  try {
    return readFileSync(path).equals(Buffer.from(text))
  } catch (error) {
    log({
      level: 'warn',
      operation: 'task.state-file.read',
      error,
    })

    return false
  }
}

export function* writeTaskStateSteps({
  home,
  titan,
  state,
  written,
}: {
  home: string
  titan: string
  state: TitanState
  written: Map<string, string>
}): Generator<void> {
  const cards = Object.values(state.cards)
  const queued = {
    ...state,
    cards: Object.fromEntries(cards.filter(card => card.queue).map(card => [
      card.id,
      card,
    ])),
  }
  const sessionsWithWorkingChild = findSessionsWithWorkingChild({ sessions: state.sessions ?? {} })

  const now = Date.now()
  const sweep = now - (verifiedAt.get(written) ?? 0) >= VERIFY_EVERY_MS

  if (sweep) {
    verifiedAt.set(
      written,
      now,
    )
  }

  for (const card of cards) {
    yield

    if (card.id === TITAN_CARD) {
      continue
    }

    try {
      const text = taskStateText({
        state,
        card,
        queued,
        sessionsWithWorkingChild,
      })
      const previous = written.get(card.id)

      if (!sweep && previous === text) {
        continue
      }

      const path = join(
        taskFiles({
          home,
          titan,
          task: card.id,
        }),
        STATE_FILE,
      )
      const current = lstatSync(
        path,
        { throwIfNoEntry: false },
      )
      const unchanged = current?.isFile()
        && (previous === undefined ? matchesTaskState({
          path,
          text,
        }) : previous === text)

      if (unchanged) {
        written.set(
          card.id,
          text,
        )

        continue
      }

      replaceFile({
        path,
        text,
      })

      written.set(
        card.id,
        text,
      )
    } catch (error) {
      written.delete(card.id)
      log({
        level: 'error',
        operation: 'task.state-file',
        titanId: titan,
        taskId: card.id,
        error,
      })
    }
  }
}

export function writeTaskStates({ ...options }: Parameters<typeof writeTaskStateSteps>[0]): void {
  finishLoading({ steps: writeTaskStateSteps(options) })
}
