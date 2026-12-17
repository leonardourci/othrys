import { readFileSync } from 'node:fs'
import { applyDecision } from '#core/decision.ts'
import { background } from '#core/background.ts'
import { log } from '#core/diagnostics.ts'
import { decidePush } from './push.ts'

const STATUSES = new Set([
  'working',
  'waiting',
  'needs-you',
  'blocked',
  'done',
])

export interface TaskJsonEdit {
  title?: string
  tags?: string[]
}

const problems = new Map<string, string>()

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

// Only what would break Othrys is refused: unreadable JSON, another task's id, an unknown status word or a wrong type.
function problemOf({
  document,
  task,
}: {
  document: Record<string, unknown> | undefined
  task: string
}): string | undefined {
  if (!document) {
    return 'task.json is not a JSON object'
  }

  if (document.id !== task) {
    return `task.json names a different task: ${JSON.stringify(document.id)}`
  }

  if (document.status !== null && !STATUSES.has(String(document.status))) {
    return `unknown status ${JSON.stringify(document.status)}`
  }

  if (typeof document.title !== 'string' || !document.title.trim()) {
    return 'title must be a non-empty string'
  }

  if (!Array.isArray(document.tags) || document.tags.some(tag => typeof tag !== 'string')) {
    return 'tags must be a list of strings'
  }

  return undefined
}

// What a person changed in task.json since Othrys last wrote it. The other fields come from the card and are written back.
export function taskJsonEdit({
  path,
  known,
  task,
}: {
  path: string
  known: string
  task: string
}): {
  edit?: TaskJsonEdit
  problem?: string
} {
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

  if (disk === known) {
    problems.delete(path)

    return {}
  }

  const document = readObject({ text: disk })
  const problem = problemOf({
    document,
    task,
  })

  if (problem) {
    return { problem }
  }

  problems.delete(path)
  const before = readObject({ text: known })!
  const edit: TaskJsonEdit = {}

  if (document!.title !== before.title) {
    edit.title = document!.title as string
  }

  if (JSON.stringify(document!.tags) !== JSON.stringify(before.tags)) {
    edit.tags = document!.tags as string[]
  }

  return Object.keys(edit).length ? { edit } : {}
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
  if (problems.get(path) === problem) {
    return
  }

  problems.set(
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
    run: async () => {
      const { withWriter } = await import('#core/writer.ts')

      await withWriter({
        titanId: titan,
        fn: ({ writer }) => applyDecision({
          writer,
          decision: decidePush({
            state: writer.state,
            key: writer.state.cards[task]!.key,
            input: edit,
            meta: {
              at: new Date().toISOString(),
              actor: 'file',
            },
          }),
        }),
      })
    },
  })
}
