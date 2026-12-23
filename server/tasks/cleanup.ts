import { lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import type { TitanState } from '#core/model.ts'
import { runFile } from '#core/run-process.ts'
import type { DoneAfterHours } from '#settings/model.ts'
import { readSettings } from '#settings/store.ts'
import { canonical, taskRuntimeDir } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { cleanFolder, type RunQuietly } from './cleanup-folder.ts'
import type { Card } from './model.ts'
import { finishedDeadline, HOUR_MS } from './retention-rules.ts'

// Holds the done time the folder was cleaned for, so a restart skips it and a task finished again is cleaned again.
const CLEANED_FILE = 'cleaned.json'
const RETRY_MS = HOUR_MS
const LOWEST_PRIORITY = '19'
const OUTPUT_LIMIT = 64 * 1024 * 1024

async function cleanedFor({ folder }: { folder: string }): Promise<string | undefined> {
  try {
    const saved = JSON.parse(await readFile(
      join(
        folder,
        CLEANED_FILE,
      ),
      'utf8',
    )) as { doneAt?: string }

    return saved.doneAt
  } catch {
    return undefined
  }
}

// A reply can set a finished task's worker running again, and its folder waits until that turn ends.
function cleanupDeadline({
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

// Shared by every Titan, so one task's folder is cleaned at a time.
let lastTurn: Promise<void> = Promise.resolve()

// Clears packages and builds out of a finished task's runtime folder once the setting that hides finished cards is up.
export function createTaskCleanup({
  titanId,
  state,
  changed,
}: {
  titanId: string
  state(): TitanState
  changed(): void
}) {
  const stopped = new AbortController()
  const cleaned = new Map<string, string>()
  const retries = new Map<string, {
    at: number
    reason: string
  }>()
  let running = false
  let current: Promise<void> | undefined

  const runQuietly: RunQuietly = async ({
    command,
    args,
  }) => {
    const { stdout } = await runFile({
      command: 'nice',
      args: [
        '-n',
        LOWEST_PRIORITY,
        command,
        ...args,
      ],
      options: {
        signal: stopped.signal,
        maxBuffer: OUTPUT_LIMIT,
      },
    })

    return stdout
  }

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
  }: {
    task: string
    reason: string
    error?: unknown
  }) => {
    const known = retries.get(task)
    retries.set(
      task,
      {
        at: Date.now() + RETRY_MS,
        reason,
      },
    )

    if (known?.reason === reason) {
      return
    }

    const line = {
      operation: 'task.cleanup',
      titanId,
      taskId: task,
      status: `skipped: ${reason}`,
    }

    log(error === undefined ? line : {
      ...line,
      level: 'warn',
      error,
    })
  }

  const clean = async ({ task }: { task: string }) => {
    const started = performance.now()
    const doneAt = state().cards[task]?.doneAt

    const due = () => {
      const card = state().cards[task]

      return !stopped.signal.aborted && card?.doneAt === doneAt && cleanupDeadline({
        card,
        hours: readSettings().settings.doneAfterHours,
      }) !== undefined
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

      if (!entry?.isDirectory() || await cleanedFor({ folder }) === doneAt) {
        cleaned.set(
          task,
          doneAt,
        )

        return
      }

      const result = await cleanFolder({
        titanId,
        task,
        root: canonical({ path: folder }) ?? folder,
        due,
        runQuietly,
      })

      if (stopped.signal.aborted) {
        return
      }

      if ('skipped' in result) {
        skip({
          task,
          reason: result.skipped,
        })

        return
      }

      replaceFile({
        path: join(
          folder,
          CLEANED_FILE,
        ),
        text: JSON.stringify({ doneAt }),
      })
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
      if (!stopped.signal.aborted) {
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

    for (const { task } of due) {
      const turn = lastTurn.then(() => {
        current = clean({ task })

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
    start(): void {
      if (running || stopped.signal.aborted || !deadlines().some(({ at }) => at <= Date.now())) {
        return
      }

      running = true
      void cleanDue().finally(() => {
        running = false
        changed()
      })
    },
    // Stops the command in hand; the next server start cleans the rest.
    async close(): Promise<void> {
      stopped.abort()
      await current
    },
  }
}
