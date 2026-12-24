import { setImmediate } from 'node:timers/promises'
import type { Output } from '#core/cli-support.ts'
import { log } from '#core/diagnostics.ts'
import { nativeHome } from '#core/native-home.ts'
import { requestInvocation } from '#core/request-context.ts'
import { loadTitan } from '#core/store.ts'
import { TitanError } from '#store/errors.ts'
import { LOADING_YIELD_MS } from '#store/loading.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { neverStarted } from './card-status.ts'
import type { Card } from './model.ts'
import { findCard } from './push-rules.ts'
import { NOT_STARTED, RUNNING, type SavedStatus } from './state-changes.ts'
import { taskTimes, type TaskTimes, type TimeChange, type TimeCommand } from './times-file.ts'

const LONGEST_COMMANDS = 10
const SECOND_MS = 1000
const MINUTE_SECONDS = 60
const HOUR_MINUTES = 60
const PARTIAL = 'This time is from before state lines: it shows only turns and outcomes, without needs you, pauses or reasons.'

interface Period {
  from: string
  to: string
}

interface Span extends Period {
  state: string
  ms: number
  why?: string
  by?: string
  open?: true
  derived?: true
}

interface CommandSpan extends Period {
  ms: number
  tool: string
  what: string
}

interface TaskRow {
  task: string
  title: string
  titan: string
  project?: string
  ms: number
  spans: Span[]
}

export interface RanBetween extends Period {
  tasks: TaskRow[]
  commands: (CommandSpan & { task: string })[]
  // Titans whose own log cannot be read, so what they ran is missing here.
  unreadable?: string[]
}

const msBetween = ({
  from,
  to,
}: Period) => Date.parse(to) - Date.parse(from)

function spansWithin({
  changes,
  period,
  now,
}: {
  changes: TimeChange[]
  period: Partial<Period>
  now: string
}): Span[] {
  const distinct = changes.filter((
    change,
    index,
  ) => change.state !== changes[index - 1]?.state)

  return distinct.flatMap((
    change,
    index,
  ) => {
    const {
      at,
      ...rest
    } = change
    const next = distinct[index + 1]
    const until = next?.at ?? now
    const span: Period = {
      from: period.from && period.from > at ? period.from : at,
      to: period.to && period.to < until ? period.to : until,
    }

    if (span.from >= span.to) {
      return []
    }

    return [
      {
        ...span,
        ms: msBetween(span),
        state: rest.state,
        why: rest.why,
        by: rest.by,
        ...(next || span.to < until ? {} : { open: true as const }),
        ...(rest.derived ? { derived: true as const } : {}),
      },
    ]
  })
}

function commandsWithin({
  commands,
  period,
}: {
  commands: TimeCommand[]
  period: Partial<Period>
}): CommandSpan[] {
  return commands.filter(command => {
    const endedBefore = period.from !== undefined && command.to <= period.from
    const startedAfter = period.to !== undefined && command.from >= period.to

    return !endedBefore && !startedAfter
  }).map(({
    from,
    to,
    tool,
    what,
  }) => ({
    from,
    to,
    ms: msBetween({
      from,
      to,
    }),
    tool,
    what,
  }))
}

const longest = <T extends CommandSpan>({ commands }: { commands: T[] }): T[] => commands.sort((
  a,
  b,
) => b.ms - a.ms).slice(
  0,
  LONGEST_COMMANDS,
)

function savedStatus({
  titan,
  task,
}: {
  titan: string
  task: string
}): SavedStatus | undefined {
  return nativeHome().files.saved({
    titan,
    task: task === TITAN_CARD ? undefined : task,
  })?.value?.status
}

function timesOf({
  titan,
  titanDir,
  task,
  from,
}: {
  titan: string
  titanDir: string
  task: string
  from?: string
}): Promise<TaskTimes> {
  const ofTitan = task === TITAN_CARD

  return taskTimes({
    titan,
    task,
    dir: ofTitan ? titanDir : nativeHome().files.locateTask({ task })!.dir,
    decisions: ofTitan ? 'titan.log' : 'task.log',
    from,
    status: () => savedStatus({
      titan,
      task,
    }),
  })
}

// Answered from memory, so a task that cannot have run in the period costs no file.
function mayHaveRun({
  card,
  status,
  period,
}: {
  card: Card
  status?: SavedStatus
  period: Period
}): boolean {
  if (neverStarted({ card }) || (card.createdAt && card.createdAt >= period.to)) {
    return false
  }

  const running = status?.state === RUNNING || card.sessionActivity === 'working'
  const lastChange = [
    status?.at,
    card.turnEndedAt,
  ].filter(at => at !== undefined).sort()
    .at(-1)

  return running || !lastChange || lastChange >= period.from
}

// What ran between two times, on every Titan, since they share the computer. It reads only the small times files of tasks that may have run then.
export async function ranBetween({
  period,
  now,
}: {
  period: Period
  now: string
}): Promise<RanBetween> {
  const started = performance.now()
  const { files } = nativeHome()
  const titans = files.titans()
  const unreadable = titans.filter(titan => files.segments({ titan })?.issue)
  const tasks: TaskRow[] = []
  const commands: RanBetween['commands'] = []
  let nextYield = performance.now() + LOADING_YIELD_MS
  let filesRead = 0
  let bytes = 0

  for (const titan of titans.filter(titan => !unreadable.includes(titan))) {
    const {
      dir,
      state,
    } = loadTitan({ titanId: titan })

    for (const card of Object.values(state.cards)) {
      const ofTitan = card.id === TITAN_CARD
      const saved = files.saved({
        titan,
        task: ofTitan ? undefined : card.id,
      })
      const readable = saved && !saved.issue

      if (!readable || !mayHaveRun({
        card,
        status: saved.value?.status,
        period,
      })) {
        continue
      }

      if (performance.now() >= nextYield) {
        await setImmediate()
        nextYield = performance.now() + LOADING_YIELD_MS
      }

      const times = await timesOf({
        titan,
        titanDir: dir,
        task: card.id,
        from: period.from,
      })
      filesRead += 1
      bytes += times.bytes
      const spans = spansWithin({
        changes: times.changes,
        period,
        now,
      }).filter(span => span.state === RUNNING)

      if (!spans.length) {
        continue
      }

      tasks.push({
        task: card.id,
        title: ofTitan ? `Titan ${titan}` : card.title,
        titan,
        project: card.project,
        ms: spans.reduce(
          (
            sum,
            span,
          ) => sum + span.ms,
          0,
        ),
        spans,
      })

      for (const command of commandsWithin({
        commands: times.commands,
        period,
      })) {
        commands.push({
          ...command,
          task: card.id,
        })
      }
    }
  }

  log({
    operation: 'times.read',
    count: filesRead,
    bytes,
    ms: performance.now() - started,
  })

  return {
    ...period,
    tasks: tasks.sort((
      a,
      b,
    ) => b.ms - a.ms),
    commands: longest({ commands }),
    ...(unreadable.length ? { unreadable } : {}),
  }
}

async function oneTask({
  titanId,
  ref,
  period,
  now,
}: {
  titanId: string
  ref: string
  period: Partial<Period>
  now: string
}) {
  const {
    dir,
    state,
  } = loadTitan({ titanId })
  const card = findCard({
    state,
    ref,
  })
  const times = await timesOf({
    titan: titanId,
    titanDir: dir,
    task: card.id,
    from: period.from,
  })
  const spans = spansWithin({
    changes: times.changes,
    period,
    now,
  })
  const total: Record<string, number> = {}

  for (const span of spans) {
    total[span.state] = (total[span.state] ?? 0) + span.ms
  }

  return {
    task: card.id,
    title: card.title,
    titan: titanId,
    ...(spans.some(span => span.derived && span.state !== NOT_STARTED) ? { partial: PARTIAL } : {}),
    total,
    spans,
    commands: longest({
      commands: commandsWithin({
        commands: times.commands,
        period,
      }),
    }),
  }
}

function lengthText({ ms }: { ms: number }): string {
  const seconds = Math.round(ms / SECOND_MS)
  const minutes = Math.floor(seconds / MINUTE_SECONDS)
  const hours = Math.floor(minutes / HOUR_MINUTES)

  if (hours) {
    return `${hours}h ${minutes % HOUR_MINUTES}m`
  }

  return minutes ? `${minutes}m ${seconds % MINUTE_SECONDS}s` : `${seconds}s`
}

const spanText = ({ span }: { span: Span }) => [
  span.from,
  lengthText(span),
  span.state,
  ...(span.why ? [`(${span.why})`] : []),
  ...(span.open ? ['until now'] : []),
].join(' ')

const commandText = ({ command }: { command: CommandSpan }) =>
  `${command.from} ${lengthText(command)} ${command.tool}: ${command.what}`

const taskText = ({ times }: { times: Awaited<ReturnType<typeof oneTask>> }): Output => ({
  ...times,
  total: Object.fromEntries(Object.entries(times.total).map(([
    state,
    ms,
  ]) => [
    state,
    lengthText({ ms }),
  ])),
  spans: times.spans.map(span => spanText({ span })),
  commands: times.commands.map(command => commandText({ command })),
})

const ranText = ({ ran }: { ran: RanBetween }): Output => ({
  ...ran,
  tasks: ran.tasks.map(row => {
    const spans = row.spans.map(span => `${span.from} to ${span.to}`).join(', ')

    return `${lengthText(row)} ${row.title} (${row.task}, ${row.titan}): ${spans}`
  }),
  commands: ran.commands.map(command => `${commandText({ command })} (${command.task})`),
})

function timeOf({
  value,
  flag,
}: {
  value: string | boolean | undefined
  flag: string
}): string | undefined {
  if (value === undefined) {
    return undefined
  }

  const time = Date.parse(String(value))

  if (Number.isNaN(time)) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `${flag} takes a time such as 2026-12-24T18:00:00Z`,
    })
  }

  return new Date(time).toISOString()
}

// The page and --json get the numbers; the plain command line gets one readable line each.
export async function timesCommand({
  values,
  ref,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  ref?: string
  titanId: string
}): Promise<Output> {
  const { plain } = requestInvocation()
  const now = new Date().toISOString()
  const from = timeOf({
    value: values.from,
    flag: '--from',
  })
  const to = timeOf({
    value: values.to,
    flag: '--to',
  })

  if (from && from >= (to ?? now)) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: '--from must be before --to, or before now without --to',
    })
  }

  if (ref) {
    const times = await oneTask({
      titanId,
      ref,
      period: {
        from,
        to,
      },
      now,
    })

    return plain ? taskText({ times }) : times
  }

  if (!from) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Name a task, or pass --from <time> to list what ran since then on every Titan',
    })
  }

  const ran = await ranBetween({
    period: {
      from,
      to: to ?? now,
    },
    now,
  })

  return plain ? ranText({ ran }) : { ...ran }
}
