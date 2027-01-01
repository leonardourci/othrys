import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMMON, parse, type Options, type Output } from '#cli/cli-support.ts'
import { loadTitan } from '#store/store.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import { markedText, requireAbout } from './about.ts'
import { workerTaskDir } from './worker-log.ts'
import { REPORT_VERBS } from './report-verbs.ts'
import { untilTime } from '#tasks/worker-wait.ts'
import { workerIdentity } from '#workers/worker-identity.ts'

const STATES = [
  'done',
  'waiting',
  'needs-you',
  'blocked',
]

const KINDLESS = [
  'waiting',
  'link',
]

export const REPORT_OPTIONS: Options = {
  ...COMMON,
  task: { type: 'string' },
  until: { type: 'string' },
  about: { type: 'string' },
}

const LINE_BREAKS = /\s*[\r\n]+\s*/g

const joinLines = ({ text }: { text: string }) => text.trim().replace(
  LINE_BREAKS,
  ' ',
)

const USAGE: Record<string, string> = {
  status: `othrys task status <${STATES.join('|')}> "<text>" --about <kind> [--until <ISO time|minutes>]`,
  note: 'othrys task note "<text>" --about <kind>',
  link: 'othrys task link <url or document path> "<label>"',
  reply: 'othrys task reply "<text>" --about <kind>',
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
  about,
}: {
  verb: string
  words: string[]
  until?: string
  about?: string
}): string {
  const status = verb === 'status'
  const code = status ? knownState({
    verb,
    state: words[0],
  }) : verb

  if (!KINDLESS.includes(code)) {
    requireAbout({ about })
  }

  const said = (status ? words.slice(1) : words).join(' ')
  const text = markedText({
    about,
    text: said,
  })

  if (text !== said && KINDLESS.includes(code)) {
    throw invalid({
      message: `a ${code} line cannot be about something else`,
      verb,
      hint: 'say it in a note, or in the done, blocked or reply line',
    })
  }

  if (until !== undefined && code !== 'waiting') {
    throw invalid({
      message: '--until only applies to a waiting status',
      verb,
    })
  }

  const lineText = until === undefined ? text : `${text} until ${until}`

  if (until !== undefined && untilTime({
    until,
    declaredAt: Date.now(),
  }) === undefined) {
    throw invalid({
      message: `cannot read --until "${until}"`,
      verb,
      hint: 'give an ISO time such as 2026-12-17T15:00:00Z or a number of minutes such as 30',
    })
  }

  if (said.trim() === '') {
    throw invalid({
      message: 'the report needs some text',
      verb,
    })
  }

  return joinLines({ text: `${code}: ${lineText}` })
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
    about: typeof values.about === 'string' ? values.about : undefined,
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
