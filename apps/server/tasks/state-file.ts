import { observedReviews } from '#deslop/observed.ts'
import { reviewLines } from '#deslop/review.ts'
import { finishLoading } from '#store/loading.ts'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import type { TitanState } from '#store/model.ts'
import { taskFiles } from '#store/file-home.ts'
import { replaceFile } from '#store/storage.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TASK_JSON, taskJsonText } from './task-json.ts'
import { applyTaskJsonEdit, findTaskJsonEdit, reportTaskJsonProblem } from './task-json-edit.ts'
import { savedWorkNote } from '#projects/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { liveTask } from './select.ts'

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

  lines.push(...reviewLines({
    reviews: observedReviews({ task: card.id }),
    links: card.links,
  }))

  for (const item of card.branches ?? []) {
    lines.push(`branch: ${item.repository} ${item.branch}`)
  }

  if (card.copy && card.copy.state !== 'removed') {
    lines.push(`copy: ${card.copy.path}`)
  }

  const savedWork = savedWorkNote({ copy: card.copy })

  if (savedWork) {
    lines.push(`saved work: ${savedWork}`)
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
  written.delete(writtenTaskJsonKey({ task }))
}

interface WriteBudget {
  left: number
  skipped: number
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
      budget.skipped += 1
      written.delete(key)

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

const queuedTasks = ({ state }: { state: TitanState }): TitanState => ({
  ...state,
  cards: Object.fromEntries(Object.entries(state.cards).filter(([
    , card,
  ]) => card.queue)),
})

export function* writeTaskStateSteps({
  home,
  titan,
  state: current,
  written,
  limit = Infinity,
  changed,
  onlyChanged = false,
  pending,
}: {
  home: string
  titan: string
  // KEEP: asked again for each task: steps may pause, and an older text must not replace a newer one.
  state(): TitanState | undefined
  written: Map<string, string>
  limit?: number
  changed?: ReadonlySet<string>
  onlyChanged?: boolean
  pending?: Set<string>
}): Generator<void, boolean> {
  const budget: WriteBudget = {
    left: limit,
    skipped: 0,
  }
  let state = current()

  if (!state) {
    return false
  }

  let queued = queuedTasks({ state })
  const now = Date.now()
  const recheckedAtByTitan = writtenFilesRecheckedAt.get(written) ?? new Map<string, number>()
  const lastRecheckedAt = recheckedAtByTitan.get(titan) ?? 0
  const recheckIsDue = now - lastRecheckedAt >= RECHECK_WRITTEN_FILES_EVERY_MS
  const recheckWrittenFiles = recheckIsDue && !onlyChanged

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

  for (const id of Object.keys(state.cards)) {
    yield

    const latest = current()

    if (!latest) {
      return false
    }

    if (latest !== state) {
      state = latest
      queued = queuedTasks({ state })
    }

    const card = state.cards[id]

    if (!card) {
      continue
    }

    const cardChanged = changed?.has(card.id) ?? false

    if (card.id === TITAN_CARD || onlyChanged && !cardChanged) {
      continue
    }

    const hiddenAndUnchanged = !recheckWrittenFiles && !liveTask({ card }) && !cardChanged

    if (hiddenAndUnchanged && written.has(card.id)) {
      continue
    }

    const skippedBefore = budget.skipped

    try {
      const folder = taskFiles({
        home,
        titan,
        task: card.id,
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
        }),
        recheck: recheckWrittenFiles,
        budget,
      })

      if (budget.skipped > skippedBefore) {
        pending?.add(card.id)
      }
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

  return budget.skipped > 0
}

export function writeTaskStates({
  ...options
}: Parameters<typeof writeTaskStateSteps>[0]): boolean {
  return finishLoading({ steps: writeTaskStateSteps(options) })
}
