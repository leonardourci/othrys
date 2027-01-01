import { setTimeout as sleep } from 'node:timers/promises'
import type { Output } from '#cli/cli-support.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { nativeHome } from '#store/native-home.ts'
import { requestInvocation } from '#cli/request-context.ts'
import { loadTitan } from '#store/store.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { neverStarted } from './card-status.ts'
import type { Card } from './model.ts'
import { findCard } from './push-rules.ts'
import { forgetDays, markFilled, pointerOf, savedStretches, saveStretches, turnsMayBeMissingFrom, type Period as MsPeriod, type Stretch } from './ran-days.ts'
import { NOT_STARTED, RUNNING, type SavedStatus } from './state-changes.ts'
import { taskTimes, type TaskTimes, type TimeChange, type TimeCommand } from './times-file.ts'

const LONGEST_COMMANDS = 10
const SECOND_MS = 1000
const MINUTE_SECONDS = 60
const HOUR_MINUTES = 60
const LOOK_AGAIN_MS = 250
const PAUSE_BETWEEN_STEPS_MS = 25
const STRETCHES_IN_A_STEP = 500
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

export interface CommandSpan extends Period {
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

interface RanBetween extends Period {
  tasks: TaskRow[]
  commands: (CommandSpan & { task: string })[]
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

interface Subject {
  titan: string
  titanDir: string
  card: Card
}

function* readableCards(): Generator<Subject> {
  const { files } = nativeHome()

  for (const titan of files.titans().filter(id => !files.segments({ titan: id })?.issue)) {
    const {
      dir,
      state,
    } = loadTitan({ titanId: titan })

    for (const card of Object.values(state.cards)) {
      const saved = files.saved({
        titan,
        task: card.id === TITAN_CARD ? undefined : card.id,
      })

      if (saved && !saved.issue && !neverStarted({ card })) {
        yield {
          titan,
          titanDir: dir,
          card,
        }
      }
    }
  }
}

function changedAfter({
  subject: {
    titan,
    card,
  },
  at,
}: {
  subject: Subject
  at: number
}): boolean {
  const changes = [
    savedStatus({
      titan,
      task: card.id,
    })?.at,
    card.turnEndedAt,
  ].filter(change => change !== undefined)

  return !changes.length || changes.some(change => Date.parse(change) > at)
}

const finishedStretches = ({
  titan,
  task,
  changes,
  now,
}: {
  titan: string
  task: string
  changes: TimeChange[]
  now: string
}): Stretch[] => spansWithin({
  changes,
  period: {},
  now,
}).filter(span => span.state === RUNNING && !span.open)
  .map(span => ({
    titan,
    task,
    from: Date.parse(span.from),
    to: Date.parse(span.to),
  }))

let firstFilling: Promise<void> | undefined

export const daysFilled = () => firstFilling ?? Promise.resolve()

let somebodyWaits = false

const nextStep = () => sleep(somebodyWaits ? 0 : PAUSE_BETWEEN_STEPS_MS)

async function fillDays({
  missingFrom,
  stopped,
}: {
  missingFrom?: number
  stopped(): boolean
}): Promise<void> {
  // KEEP: A stop ends the wait before this, and reading the cards from the closed home would log STORE_CLOSED.
  if (stopped()) {
    return
  }

  const started = performance.now()
  let count = 0

  for (const subject of readableCards()) {
    if (missingFrom !== undefined && !changedAfter({
      subject,
      at: missingFrom,
    })) {
      continue
    }

    await nextStep()

    if (stopped()) {
      return
    }

    const {
      titan,
      titanDir,
      card: { id: task },
    } = subject
    const { changes } = await timesOf({
      titan,
      titanDir,
      task,
      from: missingFrom === undefined ? undefined : new Date(missingFrom).toISOString(),
    })
    const stretches = finishedStretches({
      titan,
      task,
      changes,
      now: new Date().toISOString(),
    }).filter(({ to }) => to > (missingFrom ?? 0))

    for (let first = 0; first < stretches.length; first += STRETCHES_IN_A_STEP) {
      await nextStep()
      saveStretches({
        stretches: stretches.slice(
          first,
          first + STRETCHES_IN_A_STEP,
        ),
      })
    }

    count += 1
  }

  markFilled()
  log({
    operation: 'ran.fill',
    count,
    ms: performance.now() - started,
  })
}

export function fillRanDays({
  startOver,
  calmMs,
  stopped,
}: {
  startOver: Promise<void>
  calmMs: number
  stopped(): boolean
}): Promise<void> {
  forgetDays()
  somebodyWaits = false
  const missingFrom = turnsMayBeMissingFrom()

  const calm = async () => {
    const until = Date.now() + calmMs

    while (!somebodyWaits && !stopped() && Date.now() < until) {
      await sleep(LOOK_AGAIN_MS)
    }
  }

  const filled = startOver.then(calm).then(() => fillDays({
    missingFrom,
    stopped,
  }))
    .catch(error => log({
      level: 'error',
      operation: 'ran.fill',
      error,
    }))
  firstFilling = missingFrom === undefined ? filled : undefined

  return filled
}

function runningNow({ now }: { now: number }): (Stretch & { open: true })[] {
  return [...readableCards()].flatMap(({
    titan,
    card: { id: task },
  }) => {
    const status = savedStatus({
      titan,
      task,
    })

    return status?.state === RUNNING ? [
      {
        titan,
        task,
        from: Date.parse(status.at),
        to: now,
        open: true as const,
      },
    ] : []
  })
}

export type RanStretch = Stretch & { open?: true }

export function stretchesSaved({ period }: { period: MsPeriod }): RanStretch[] {
  const started = performance.now()
  const stretches = [
    ...savedStretches({ period }),
    ...runningNow({ now: Date.now() }).filter(({ from }) => from < period.to),
  ]
  log({
    operation: 'times.read',
    count: stretches.length,
    ms: performance.now() - started,
  })

  return stretches
}

export async function stretchesBetween({ period }: { period: MsPeriod }): Promise<RanStretch[]> {
  if (firstFilling) {
    somebodyWaits = true
    await firstFilling
  }

  return stretchesSaved({ period })
}

async function ranBetween({
  period,
  now,
}: {
  period: Period
  now: string
}): Promise<RanBetween> {
  const { files } = nativeHome()
  const unreadable = files.titans().filter(titan => files.segments({ titan })?.issue)
  const ran = await stretchesBetween({
    period: {
      from: Date.parse(period.from),
      to: Date.parse(period.to),
    },
  })
  const pointers = new Set(ran.map(pointerOf))
  const tasks: TaskRow[] = []
  const commands: RanBetween['commands'] = []

  for (const {
    titan,
    titanDir,
    card,
  } of readableCards()) {
    const pointer = pointerOf({
      titan,
      task: card.id,
    })

    if (!pointers.has(pointer)) {
      continue
    }

    const times = await timesOf({
      titan,
      titanDir,
      task: card.id,
      from: period.from,
    })
    const spans = spansWithin({
      changes: times.changes,
      period,
      now,
    }).filter(span => span.state === RUNNING)
    tasks.push({
      task: card.id,
      title: card.id === TITAN_CARD ? `Titan ${titan}` : card.title,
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

export function timeOf({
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
