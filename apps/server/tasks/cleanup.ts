import { lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import type { TitanState } from '#store/model.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { readSettings } from '#settings/store.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { cleanTask, putBackCutOffMove } from './cleanup-folder.ts'
import { searchLinksOnce, type LinksTo } from './leftovers.ts'
import type { Card } from './model.ts'
import { finishedDeadline, HOUR_MS } from './retention-rules.ts'
import { quietRunner } from './run-quietly.ts'

const CLEANED_FILE = 'cleaned.json'
// KEEP: raise it when the cleanup learns to remove more, so tasks closed before are cleaned once more.
const CLEANED_COVERS = 3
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
      const deadline = cleanupDeadline({
        card,
        hours,
      })

      if (deadline !== undefined && cleaned.get(card.id) !== card.doneAt) {
        waiting.push({
          task: card.id,
          at: Math.max(
            deadline,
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
    reason,
    error,
    count = 0,
    bytes = 0,
  }: {
    task: string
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
    const doneAt = state().cards[task]?.doneAt

    const due = () => {
      const card = state().cards[task]

      const deadline = card && cleanupDeadline({
        card,
        hours: readSettings().settings.doneAfterHours,
      })

      return !closing.aborted && card?.doneAt === doneAt
        && deadline !== undefined && deadline <= Date.now()
    }

    try {
      if (!doneAt || !due()) {
        return
      }

      const folder = taskRuntimeDir({ task })
      const entry = lstatSync(
        folder,
        { throwIfNoEntry: false },
      )

      const alreadyMarked = entry?.isDirectory() && await cleanupMark({
        folder,
        doneAt,
      })

      if (!entry?.isDirectory() || alreadyMarked) {
        cleaned.set(
          task,
          doneAt,
        )

        return
      }

      const result = await cleanTask({
        titanId,
        card: state().cards[task]!,
        due,
        linksTo,
        runQuietly,
      })

      if (closing.aborted) {
        return
      }

      if (result.later) {
        skip({
          task,
          reason: result.later,
          count: result.count,
          bytes: result.bytes,
        })

        return
      }

      const lookAgainAtNextStart = result.refused

      if (!lookAgainAtNextStart) {
        replaceFile({
          path: join(
            folder,
            CLEANED_FILE,
          ),
          text: JSON.stringify({
            doneAt,
            covers: CLEANED_COVERS,
          }),
        })
      }

      cleaned.set(
        task,
        doneAt,
      )
      retries.delete(task)
      log({
        operation: 'task.cleanup',
        titanId,
        taskId: task,
        status: result.kept.length ? `cleaned, kept ${result.kept.join('; ')}` : 'cleaned',
        count: result.count,
        bytes: result.bytes,
        ms: performance.now() - started,
      })
    } catch (error) {
      if (!closing.aborted) {
        skip({
          task,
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
    // KEEP: the check of the kept copies runs git inside them, which the cleanup would take for a program that uses them.
    start({ after }: { after?: Promise<void> }): void {
      if (running || closing.aborted || !deadlines().some(({ at }) => at <= Date.now())) {
        return
      }

      running = true
      void Promise.resolve(after).then(cleanDue)
        .finally(() => {
          running = false
          changed()
        })
    },
    current: () => current,
  }
}
