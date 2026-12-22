import { randomUUID } from 'node:crypto'
import { finishLoading } from '#store/loading.ts'
import { lstatSync, readFileSync, readlinkSync, symlinkSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import type { TitanState } from '#core/model.ts'
import { taskFiles } from '#store/file-home.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TASK_JSON, taskJsonText } from './task-json.ts'
import { applyTaskJsonEdit, findTaskJsonEdit, reportTaskJsonProblem } from './task-json-edit.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { findSessionsWithWorkingChild } from '#workers/activity.ts'

export const STATE_FILE = 'state.md'

const RECHECK_WRITTEN_FILES_EVERY_MS = 60_000
export const TASK_STATE_WRITES_PER_PASS = 8
const writtenFilesRecheckedAt = new WeakMap<Map<string, string>, Map<string, number>>()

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

const writtenTaskJsonKey = ({ task }: { task: string }) => `${task}/${TASK_JSON}`

export function forgetWrittenTaskFiles({
  written,
  task,
}: {
  written: Map<string, string>
  task: string
}): void {
  written.delete(task)
  written.delete(`${task}/check-link`)
  written.delete(writtenTaskJsonKey({ task }))
}

interface WriteBudget {
  left: number
  deferred: boolean
}

function replaceFileWhenChanged({
  written,
  key,
  path,
  text,
  recheck,
  budget,
}: {
  written: Map<string, string>
  key: string
  path: string
  text: string
  recheck: boolean
  budget: WriteBudget
}): void {
  const previous = written.get(key)

  if (previous === text && !recheck) {
    return
  }

  const current = lstatSync(
    path,
    { throwIfNoEntry: false },
  )
  const unchanged = current?.isFile()
    && (previous === undefined ? matchesTaskState({
      path,
      text,
    }) : previous === text)

  if (!unchanged) {
    if (budget.left <= 0) {
      budget.deferred = true

      return
    }

    budget.left -= 1
    replaceFile({
      path,
      text,
    })
  }

  written.set(
    key,
    text,
  )
}

function bindPauseCheck({
  home,
  task,
  folder,
  written,
}: {
  home: string
  task: string
  folder: string
  written: Map<string, string>
}): void {
  const key = `${task}/check-link`

  if (written.get(key) === folder) {
    return
  }

  const runtime = join(
    home,
    'runtime',
    'tasks',
    task,
  )
  privateDir({ dir: runtime })
  const path = join(
    runtime,
    TASK_JSON,
  )
  const target = join(
    folder,
    TASK_JSON,
  )
  const current = lstatSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!current?.isSymbolicLink() || readlinkSync(path) !== target) {
    const staging = `${path}.${randomUUID()}.next`

    try {
      symlinkSync(
        target,
        staging,
      )
      renameSync(
        staging,
        path,
      )
    } finally {
      rmSync(
        staging,
        { force: true },
      )
    }
  }

  written.set(
    key,
    folder,
  )
}

// Returns whether the pass stopped at `limit` writes and left files to write.
export function* writeTaskStateSteps({
  home,
  titan,
  state,
  written,
  limit = Infinity,
}: {
  home: string
  titan: string
  state: TitanState
  written: Map<string, string>
  limit?: number
}): Generator<void, boolean> {
  const budget: WriteBudget = {
    left: limit,
    deferred: false,
  }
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
  const recheckedAtByTitan = writtenFilesRecheckedAt.get(written) ?? new Map<string, number>()
  const lastRecheckedAt = recheckedAtByTitan.get(titan) ?? 0
  const recheckWrittenFiles = now - lastRecheckedAt >= RECHECK_WRITTEN_FILES_EVERY_MS

  if (recheckWrittenFiles) {
    recheckedAtByTitan.set(
      titan,
      now,
    )
    writtenFilesRecheckedAt.set(
      written,
      recheckedAtByTitan,
    )
  }

  for (const card of cards) {
    yield

    if (card.id === TITAN_CARD) {
      continue
    }

    try {
      const folder = taskFiles({
        home,
        titan,
        task: card.id,
      })

      bindPauseCheck({
        home,
        task: card.id,
        folder,
        written,
      })

      replaceFileWhenChanged({
        written,
        key: card.id,
        path: join(
          folder,
          STATE_FILE,
        ),
        text: taskStateText({
          state,
          card,
          queued,
          sessionsWithWorkingChild,
        }),
        recheck: recheckWrittenFiles,
        budget,
      })
      const jsonKey = writtenTaskJsonKey({ task: card.id })
      const jsonPath = join(
        folder,
        TASK_JSON,
      )
      const found = findTaskJsonEdit({
        path: jsonPath,
        lastWritten: written.get(jsonKey),
        task: card.id,
      })

      if (found.problem !== undefined) {
        reportTaskJsonProblem({
          path: jsonPath,
          titan,
          task: card.id,
          problem: found.problem,
        })

        continue
      }

      if (found.changedText !== undefined) {
        written.set(
          jsonKey,
          found.changedText,
        )
      }

      if (found.edit) {
        applyTaskJsonEdit({
          titan,
          task: card.id,
          edit: found.edit,
        })

        continue
      }

      replaceFileWhenChanged({
        written,
        key: jsonKey,
        path: jsonPath,
        text: taskJsonText({
          state,
          card,
          titan,
          sessionsWithWorkingChild,
        }),
        recheck: recheckWrittenFiles,
        budget,
      })
    } catch (error) {
      forgetWrittenTaskFiles({
        written,
        task: card.id,
      })
      log({
        level: 'error',
        operation: 'task.state-file',
        titanId: titan,
        taskId: card.id,
        error,
      })
    }
  }

  return budget.deferred
}

export function writeTaskStates({
  ...options
}: Parameters<typeof writeTaskStateSteps>[0]): boolean {
  return finishLoading({ steps: writeTaskStateSteps(options) })
}
