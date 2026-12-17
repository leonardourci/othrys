import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMMON, parse, type Options, type Output } from '#core/cli-support.ts'
import { loadTitan } from '#core/store.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import { workerTaskDir } from './worker-log.ts'
import { REPORT_VERBS } from './report-verbs.ts'
import { declaredUntil, untilTime } from '#tasks/worker-wait.ts'
import { workerIdentity } from './worker-identity.ts'

const STATES = [
  'done',
  'waiting',
  'needs-you',
  'blocked',
]

export const REPORT_OPTIONS: Options = {
  ...COMMON,
  task: { type: 'string' },
  until: { type: 'string' },
}

const USAGE: Record<string, string> = {
  status: `othrys task status <${STATES.join('|')}> "<text>" [--until <ISO time|minutes>]`,
  note: 'othrys task note "<text>"',
  link: 'othrys task link <url> "<label>"',
  reply: 'othrys task reply "<text>"',
}

const VERBS = new Set<string>(REPORT_VERBS)

export const isReportVerb = ({ word }: { word: string | undefined }) => VERBS.has(word ?? '')

export const reportTarget = ({ values }: { values: { task?: unknown } }) =>
  typeof values.task === 'string' ? values.task : workerIdentity()?.task

function invalid({
  message,
  verb,
  hint,
}: {
  message: string
  verb: string
  hint?: string
}): TitanError {
  const usage = `usage: ${USAGE[verb]}`

  return new TitanError({
    message,
    code: 'VALIDATION_ERROR',
    help: hint ? [
      hint,
      usage,
    ] : [usage],
  })
}

function knownState({
  verb,
  state,
}: {
  verb: string
  state: string | undefined
}): string {
  if (!state || !STATES.includes(state)) {
    throw invalid({
      message: `unknown status "${state ?? ''}"`,
      verb,
      hint: `states are ${STATES.join(', ')}`,
    })
  }

  return state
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
  const status = verb === 'status'
  const code = status ? knownState({
    verb,
    state: words[0],
  }) : verb
  const text = (status ? words.slice(1) : words).join(' ')

  if (until !== undefined && code !== 'waiting') {
    throw invalid({
      message: '--until only applies to a waiting status',
      verb,
    })
  }

  if (until !== undefined && untilTime({
    until: until.trim(),
    declaredAt: Date.now(),
  }) === undefined) {
    throw invalid({
      message: `cannot read --until "${until}"`,
      verb,
      hint: 'give an ISO time such as 2026-12-17T15:00:00Z or a number of minutes such as 30',
    })
  }

  const lineText = until === undefined ? text : `${text} until ${until}`

  if (until !== undefined && declaredUntil({ text: lineText }) !== until.trim()) {
    throw invalid({
      message: 'the text already says "until", which would be read as the deadline',
      verb,
      hint: 'rephrase the text without "until" or drop --until',
    })
  }

  const line = `${code}: ${lineText}`
  const oneLine = text.trim() !== '' && !line.includes('\n')

  if (!oneLine) {
    throw invalid({
      message: 'the report needs one line of text',
      verb,
    })
  }

  return line
}

export function reportCommand({
  verb,
  args,
}: {
  verb: string
  args: string[]
}): Output {
  const {
    values,
    positionals,
    titanId,
  } = parse({
    args,
    options: REPORT_OPTIONS,
    positionals: Number.MAX_SAFE_INTEGER,
  })
  const ref = reportTarget({ values })

  if (!ref) {
    throw invalid({
      message: 'no task: this command reports on the worker session’s task or the one --task names',
      verb,
      hint: 'run it from a worker session or pass --task <task id>',
    })
  }

  const line = reportLine({
    verb,
    words: positionals,
    until: typeof values.until === 'string' ? values.until : undefined,
  })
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
