import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { applyDecision } from '#store/decision.ts'
import { background } from '#app/background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { withWriter } from '#store/writer.ts'
import { findCard } from './push-rules.ts'
import { decidePush } from './push.ts'
import { TASK_JSON_STATUSES } from './task-json.ts'

const STATUSES = new Set<string>(TASK_JSON_STATUSES)

export interface TaskJsonEdit {
  title?: string
  tags?: string[]
}

interface EditableFields {
  title: string
  tags: string[]
}

const reportedProblems = new Map<string, string>()

function readObject({ text }: { text: string }): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)

    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

function readEditableFields({
  text,
  task,
}: {
  text: string
  task: string
}): { fields: EditableFields } | { problem: string } {
  const document = readObject({ text })

  if (!document) {
    return { problem: 'task.json is not a JSON object' }
  }

  const {
    id,
    status,
    title,
    tags,
  } = document
  const knownStatus = status === null || (typeof status === 'string' && STATUSES.has(status))

  if (id !== task) {
    return { problem: `task.json names a different task: ${JSON.stringify(id)}` }
  }

  if (!knownStatus) {
    return { problem: `unknown status ${JSON.stringify(status)}` }
  }

  if (typeof title !== 'string' || !title.trim()) {
    return { problem: 'title must be a non-empty string' }
  }

  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string' || !tag.trim())) {
    return { problem: 'tags must be a list of non-empty strings' }
  }

  return {
    fields: {
      title,
      tags,
    },
  }
}

export function findTaskJsonEdit({
  path,
  lastWritten,
  task,
}: {
  path: string
  lastWritten: string | undefined
  task: string
}): {
  problem?: string
  changedText?: string
  edit?: TaskJsonEdit
} {
  if (lastWritten === undefined) {
    return {}
  }

  let disk: string

  try {
    disk = readFileSync(
      path,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {}
    }

    throw error
  }

  if (disk === lastWritten) {
    reportedProblems.delete(path)

    return {}
  }

  const current = readEditableFields({
    text: disk,
    task,
  })

  if ('problem' in current) {
    return current
  }

  reportedProblems.delete(path)
  const before = readObject({ text: lastWritten })
  const edit: TaskJsonEdit = {}

  if (current.fields.title !== before?.title) {
    edit.title = current.fields.title
  }

  if (!isDeepStrictEqual(
    current.fields.tags,
    before?.tags,
  )) {
    edit.tags = current.fields.tags
  }

  const edited = Object.keys(edit).length > 0

  return {
    changedText: disk,
    edit: edited ? edit : undefined,
  }
}

export function reportTaskJsonProblem({
  path,
  titan,
  task,
  problem,
}: {
  path: string
  titan: string
  task: string
  problem: string
}): void {
  if (reportedProblems.get(path) === problem) {
    return
  }

  reportedProblems.set(
    path,
    problem,
  )
  log({
    level: 'warn',
    operation: 'task.json.invalid',
    titanId: titan,
    taskId: task,
    error: `${problem}; the file is left as written until it is fixed`,
  })
}

export function applyTaskJsonEdit({
  titan,
  task,
  edit,
}: {
  titan: string
  task: string
  edit: TaskJsonEdit
}): void {
  background({
    name: `task.json edit ${task}`,
    run: () => withWriter({
      titanId: titan,
      fn: ({ writer }) => applyDecision({
        writer,
        decision: decidePush({
          state: writer.state,
          key: findCard({
            state: writer.state,
            ref: task,
          }).key,
          input: edit,
          meta: {
            at: new Date().toISOString(),
            actor: 'file',
          },
        }),
      }),
    }),
  })
}
