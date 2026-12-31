import { pruneDrawingFiles } from '#drawings/files.ts'
import { withWriter } from '#store/writer.ts'
import { base } from '#cli/command-meta.ts'
import { othrysHome } from '#store/paths.ts'
import { lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { copySettling } from '#projects/copy-lease.ts'
import type { TitanState } from '#store/model.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { readSettings } from '#settings/store.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { handoffPending } from '#workers/handoff-checkout.ts'
import { isStarting } from '#workers/running-starts.ts'
import { taskHasSession } from '#workers/task-runtime.ts'
import { cleanTask, putBackCutOffMove } from './cleanup-folder.ts'
import { cleanIdleCopy } from './idle-cleanup.ts'
import { agentStartsIn, IDLE_MS, idleSince, removedPackages } from './idle-copy.ts'
import { poolCopy, searchLinksOnce, type LinksTo } from './leftovers.ts'
import type { Card } from './model.ts'
import { finishedDeadline, HOUR_MS } from './retention-rules.ts'
import { quietRunner } from './run-quietly.ts'

const CLEANED_FILE = 'cleaned.json'
// KEEP: raise it when the cleanup learns to remove more, so tasks closed before are cleaned once more.
const CLEANED_COVERS = 5
const RETRY_MS = HOUR_MS
const FIRST_PASS_DELAY_MS = 10 * 60 * 1000

export type CleanupMark = 'left out' | 'cleaned'

export async function cleanupMark({
  folder,
  doneAt,
}: {
  folder: string
  doneAt?: string
}): Promise<CleanupMark | undefined> {
  try {
    const saved = JSON.parse(await readFile(
      join(
        folder,
        CLEANED_FILE,
      ),
      'utf8',
    )) as {
      doneAt?: string
      covers?: number
      leftOut?: boolean
    }

    if (saved.doneAt !== doneAt) {
      return undefined
    }

    if (saved.leftOut) {
      return 'left out'
    }

    return saved.covers === CLEANED_COVERS ? 'cleaned' : undefined
  } catch {
    return undefined
  }
}

export function cleanupDeadline({
  card,
  hours,
}: {
  card: Card
  hours: DoneAfterHours
}): number | undefined {
  if ((card.sessionActivity ?? card.activity) === 'working') {
    return undefined
  }

  return finishedDeadline({
    card,
    hours,
  })
}

interface Planned {
  at: number
  since: string
  idle: boolean
}

function plannedCleanup({
  card,
  hours,
}: {
  card: Card
  hours: DoneAfterHours
}): Planned | undefined {
  const deadline = cleanupDeadline({
    card,
    hours,
  })

  if (deadline !== undefined && card.doneAt) {
    return {
      at: deadline,
      since: card.doneAt,
      idle: false,
    }
  }

  const since = idleSince({ card })

  return since === undefined ? undefined : {
    at: Date.parse(since) + IDLE_MS,
    since,
    idle: true,
  }
}

async function dropOlderDrawings({
  titanId,
  task,
  due,
}: {
  titanId: string
  task: string
  due(): boolean
}): Promise<void> {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!due()) {
        return
      }

      const card = writer.state.cards[task]!
      pruneDrawingFiles({
        home: othrysHome(),
        titan: titanId,
        card,
      })

      if (!card.drawings?.some(drawing => drawing.versions.length > 1)) {
        return
      }

      writer.append({
        event: {
          ...base({
            state: writer.state,
            meta: {
              actor: 'othrys',
              at: new Date().toISOString(),
            },
            cardId: task,
          }),
          type: 'task.drawings-pruned',
          data: {},
        },
      })
    },
  })
}

let lastTurn: Promise<void> = Promise.resolve()

export function createTaskCleanup({
  titanId,
  state,
  changed,
  closing,
  firstPassDelay = FIRST_PASS_DELAY_MS,
}: {
  titanId: string
  state(): TitanState
  changed(): void
  closing: AbortSignal
  firstPassDelay?: number
}) {
  putBackCutOffMove()
  const firstPassAt = Date.now() + firstPassDelay
  const cleaned = new Map<string, string>()
  const retries = new Map<string, {
    at: number
    reason: string
  }>()
  let running = false
  let current: Promise<void> | undefined

  const runQuietly = quietRunner({ signal: closing })

  const deadlines = () => {
    const hours = readSettings().settings.doneAfterHours
    const waiting: {
      task: string
      at: number
    }[] = []

    for (const card of Object.values(state().cards)) {
      const planned = plannedCleanup({
        card,
        hours,
      })

      if (planned && cleaned.get(card.id) !== planned.since) {
        waiting.push({
          task: card.id,
          at: Math.max(
            planned.at,
            retries.get(card.id)?.at ?? 0,
            firstPassAt,
          ),
        })
      }
    }

    return waiting
  }

  const skip = ({
    task,
    name,
    reason,
    error,
    count = 0,
    bytes = 0,
  }: {
    task: string
    name: string
    reason: string
    error?: unknown
    count?: number
    bytes?: number
  }) => {
    const known = retries.get(task)
    retries.set(
      task,
      {
        at: Date.now() + RETRY_MS,
        reason,
      },
    )

    if (known?.reason === reason && !count) {
      return
    }

    const line = {
      operation: 'task.cleanup',
      name,
      titanId,
      taskId: task,
      status: count ? `cleaned in part, later: ${reason}` : `skipped: ${reason}`,
      count,
      bytes,
    }

    log(error === undefined ? line : {
      ...line,
      level: 'warn',
      error,
    })
  }

  const clean = async ({
    task,
    linksTo,
  }: {
    task: string
    linksTo: LinksTo
  }) => {
    const started = performance.now()

    const planned = () => {
      const card = state().cards[task]

      return card && plannedCleanup({
        card,
        hours: readSettings().settings.doneAfterHours,
      })
    }

    const plan = planned()

    if (!plan) {
      return
    }

    const {
      since,
      idle,
    } = plan
    const name = idle ? 'idle copy' : 'finished task'
    const copy = idle ? poolCopy({ card: state().cards[task]! }) : undefined
    const agentNeedsCopy = () => (copy && agentStartsIn({ copy: copy.path }))
      || isStarting({ task }) || taskHasSession({ task })
      || copySettling({
        titanId,
        task,
      }) || handoffPending({
      titanId,
      task,
    })

    const due = () => {
      const now = planned()

      return !closing.aborted && now?.since === since && now.idle === idle
        && now.at <= Date.now() && !(idle && agentNeedsCopy())
    }

    try {
      if (!due()) {
        // KEEP: without a later look, a card whose agent holds its copy would be looked at again and again.
        if (idle && !closing.aborted) {
          skip({
            task,
            name,
            reason: 'its agent or a handover uses the copy',
          })
        }

        return
      }

      const folder = taskRuntimeDir({ task })
      const mark = idle ? undefined : await cleanupMark({
        folder,
        doneAt: since,
      })

      if (!idle && mark !== 'left out') {
        await dropOlderDrawings({
          titanId,
          task,
          due,
        })
      }

      const entry = lstatSync(
        folder,
        { throwIfNoEntry: false },
      )

      const alreadyCleaned = idle
        ? !copy || removedPackages({ copy: copy.path })?.idleSince === since
        : mark !== undefined

      if (!entry?.isDirectory() || alreadyCleaned) {
        cleaned.set(
          task,
          since,
        )

        return
      }

      const card = state().cards[task]!
      const options = {
        titanId,
        card,
        due,
        linksTo,
        runQuietly,
      }
      const result = copy ? await cleanIdleCopy({
        ...options,
        copy,
        project: card.copy!.project,
        since,
      }) : await cleanTask(options)

      if (closing.aborted) {
        return
      }

      if (result.later) {
        skip({
          task,
          name,
          reason: result.later,
          count: result.count,
          bytes: result.bytes,
        })

        return
      }

      const lookAgainAtNextStart = result.refused

      if (!idle && !lookAgainAtNextStart) {
        replaceFile({
          path: join(
            folder,
            CLEANED_FILE,
          ),
          text: JSON.stringify({
            doneAt: since,
            covers: CLEANED_COVERS,
          }),
        })
      }

      cleaned.set(
        task,
        since,
      )
      retries.delete(task)
      log({
        operation: 'task.cleanup',
        titanId,
        taskId: task,
        name,
        status: result.kept.length ? `cleaned, kept ${result.kept.join('; ')}` : 'cleaned',
        count: result.count,
        bytes: result.bytes,
        ms: performance.now() - started,
      })
    } catch (error) {
      if (!closing.aborted) {
        skip({
          task,
          name,
          reason: 'its folder could not be checked or cleaned',
          error,
        })
      }
    }
  }

  const cleanDue = async () => {
    const due = deadlines().filter(({ at }) => at <= Date.now())
    const linksTo = searchLinksOnce({ runQuietly })

    for (const { task } of due) {
      const turn = lastTurn.then(() => {
        current = clean({
          task,
          linksTo,
        })

        return current
      })
      lastTurn = turn
      await turn
    }
  }

  return {
    deadline(): number | undefined {
      const waiting = running ? [] : deadlines()

      return waiting.length ? Math.min(...waiting.map(({ at }) => at)) : undefined
    },
    start({ afterCopyCheck }: { afterCopyCheck?: Promise<void> }): void {
      if (running || closing.aborted || !deadlines().some(({ at }) => at <= Date.now())) {
        return
      }

      running = true
      void Promise.resolve(afterCopyCheck).then(cleanDue)
        .finally(() => {
          running = false
          changed()
        })
    },
    current: () => current,
  }
}
