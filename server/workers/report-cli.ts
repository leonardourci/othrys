import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMMON, parse, type Options, type Output } from '#core/cli-support.ts'
import { requestEnv } from '#core/request-context.ts'
import { loadTitan } from '#core/store.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import { workerTaskDir } from './worker-log.ts'

const STATES = [
  'done',
  'waiting',
  'needs-you',
  'blocked',
]

const REPORT_OPTIONS: Options = {
  ...COMMON,
  task: { type: 'string' },
  until: { type: 'string' },
}

export const REPORT_VERBS = new Set([
  'status',
  'note',
  'link',
  'reply',
])

const USAGE: Record<string, string> = {
  status: 'othrys task status <done|waiting|needs-you|blocked> "<text>" [--until <ISO time|minutes>]',
  note: 'othrys task note "<text>"',
  link: 'othrys task link <url> "<label>"',
  reply: 'othrys task reply "<text>"',
}

function invalid({
  message,
  verb,
  hint,
}: {
  message: string
  verb: string
  hint?: string
}): TitanError {
  return new TitanError({
    message,
    code: 'VALIDATION_ERROR',
    help: [
      ...hint ? [hint] : [],
      `usage: ${USAGE[verb]}`,
    ],
  })
}

function reportLine({
  verb,
  words,
  until,
}: {
  verb: string
  words: string[]
  until?: string
}): string {
  if (verb === 'status') {
    const [
      state,
      ...text
    ] = words

    if (!state || !STATES.includes(state)) {
      throw invalid({
        message: `unknown status "${state ?? ''}"`,
        verb,
        hint: `states are ${STATES.join(', ')}`,
      })
    }

    if (until !== undefined && state !== 'waiting') {
      throw invalid({
        message: '--until only applies to a waiting status',
        verb,
      })
    }

    return `${state}: ${text.join(' ')}${until ? ` until ${until}` : ''}`
  }

  return `${verb}: ${words.join(' ')}`
}

// A report is one worker.log line, so the file follower folds it exactly as a hand-written line.
export async function reportCommand({
  verb,
  args,
}: {
  verb: string
  args: string[]
}): Promise<Output> {
  const {
    values,
    positionals,
    titanId,
  } = parse({
    args,
    options: REPORT_OPTIONS,
    positionals: 20,
  })
  const ref = typeof values.task === 'string' ? values.task : requestEnv().OTHRYS_TASK

  if (!ref) {
    throw invalid({
      message: 'no task: this command reports on the task named by --task or OTHRYS_TASK',
      verb,
      hint: 'run it from a worker session or pass --task <task id>',
    })
  }

  const line = reportLine({
    verb,
    words: positionals,
    until: typeof values.until === 'string' ? values.until : undefined,
  })

  if (!line.slice(line.indexOf(':') + 1).trim() || line.includes('\n')) {
    throw invalid({
      message: 'the report needs one line of text',
      verb,
    })
  }

  const card = findCard({
    state: loadTitan({ titanId }).state,
    ref,
  })
  const path = join(
    workerTaskDir({
      titanId,
      task: card.id,
    }),
    'worker.log',
  )
  appendFileSync(
    path,
    `${line}\n`,
  )

  return {
    task: card.id,
    reported: line,
  }
}
