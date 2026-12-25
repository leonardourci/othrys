import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { pointerOf, TITAN_POINTER } from '#tasks/ran-days.ts'
import { stretchesBetween, type RanStretch } from '#tasks/times.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Machine, RanAnswer, RanRow } from './model.ts'
import { runsOn } from './kept-runs.ts'
import type { MachineRun } from './vitals.ts'

interface Span {
  from: number
  to: number
}

type Subject = Pick<RanRow, 'id' | 'title' | 'opens'>

function titanSubject({ titan }: { titan: string }): Subject {
  const { state } = loadTitan({ titanId: titan })

  return {
    id: pointerOf({
      titan,
      task: TITAN_CARD,
    }),
    title: state.config?.name || titan,
    opens: { titan },
  }
}

const taskSubject = ({
  titan,
  task,
  title,
}: {
  titan: string
  task: string
  title: string
}): Subject => ({
  id: task,
  title,
  opens: {
    titan,
    task,
  },
})

export function readableTitans(): string[] {
  const { files } = nativeHome()

  return files.titans().filter(titan => !files.segments({ titan })?.issue)
}

function subjectOf({
  pointer,
  readable,
}: {
  pointer: string
  readable: string[]
}): Subject | undefined {
  if (pointer.startsWith(TITAN_POINTER)) {
    const titan = readable.find(id => id === pointer.slice(TITAN_POINTER.length))

    return titan === undefined ? undefined : titanSubject({ titan })
  }

  const titan = nativeHome().files.locateTask({ task: pointer })?.titan

  if (titan === undefined || !readable.includes(titan)) {
    return undefined
  }

  const card = loadTitan({ titanId: titan }).state.cards[pointer]

  return card && taskSubject({
    titan,
    task: pointer,
    title: card.title,
  })
}

function subjectsByPointer(): ({ pointer }: { pointer: string }) => Subject | undefined {
  const readable = readableTitans()
  const known = new Map<string, Subject | undefined>()

  return ({ pointer }) => {
    if (!known.has(pointer)) {
      known.set(
        pointer,
        subjectOf({
          pointer,
          readable,
        }),
      )
    }

    return known.get(pointer)
  }
}

function joined({
  spans,
  pauseMs,
}: {
  spans: Span[]
  pauseMs: number
}): Span[] {
  const result: Span[] = []

  for (const span of spans.toSorted((
    a,
    b,
  ) => a.from - b.from)) {
    const last = result.at(-1)

    if (last && span.from - last.to <= pauseMs) {
      last.to = Math.max(
        last.to,
        span.to,
      )
    } else {
      result.push({ ...span })
    }
  }

  return result
}

const within = ({
  span,
  period,
}: {
  span: Span
  period: Span
}): Span => ({
  from: Math.max(
    span.from,
    period.from,
  ),
  to: Math.min(
    span.to,
    period.to,
  ),
})

const timeText = ({ at }: { at: number }) => new Date(at).toISOString()

interface Ran {
  subject: Subject
  spans: Span[]
}

function groupedBySubject({
  runs,
  own,
}: {
  runs: MachineRun[]
  own: RanStretch[]
}): Ran[] {
  const pointedAt = subjectsByPointer()
  const rows = new Map<string, Ran>()

  const add = ({
    subject,
    span,
  }: {
    subject: Subject
    span: Span
  }) => {
    const row = rows.get(subject.id)

    if (row) {
      row.spans.push(span)
    } else {
      rows.set(
        subject.id,
        {
          subject,
          spans: [span],
        },
      )
    }
  }

  for (const stretch of own) {
    const subject = pointedAt({ pointer: pointerOf(stretch) })

    if (subject) {
      add({
        subject,
        span: stretch,
      })
    }
  }

  for (const run of runs) {
    const pointer = run.ref ?? ''
    add({
      subject: pointedAt({ pointer }) ?? {
        id: `${pointer} ${run.name}`,
        title: run.name,
      },
      span: run,
    })
  }

  return [...rows.values()]
}

function countsAtEnds({
  ran,
  period,
  parts,
}: {
  ran: Ran[]
  period: Span
  parts: number
}): number[] {
  const step = (period.to - period.from) / parts
  const changes = Array<number>(parts + 1).fill(0)
  const firstEndAfter = ({ at }: { at: number }) => Math.ceil((at + 1 - period.from) / step) - 1

  for (const {
    from,
    to,
  } of ran.flatMap(({ spans }) => spans)) {
    changes[firstEndAfter({ at: from })]! += 1
    changes[firstEndAfter({ at: to })]! -= 1
  }

  let running = 0

  return changes.slice(
    0,
    parts,
  ).map(change => running += change)
}

export async function ranOn({
  machine: {
    address,
    reach,
  },
  from,
  to,
  parts,
  most,
}: {
  machine: Machine
  from: string
  to: string
  parts?: number
  most?: number
}): Promise<RanAnswer> {
  const here = reach === 'here'
  const period = {
    from: Date.parse(from),
    to: Date.parse(to),
  }
  const asked = runsOn({
    address,
    period,
    leaveOutOwnTurns: here,
  })
  const [
    runs,
    own,
  ] = await Promise.all([
    here ? asked.catch(() => []) : asked,
    here ? stretchesBetween({ period }) : [],
  ])
  const lengthOf = ({ spans }: Ran) => spans.reduce(
    (
      sum,
      span,
    ) => sum + span.to - span.from,
    0,
  )
  const ran = groupedBySubject({
    runs,
    own,
  }).map(({
    subject,
    spans,
  }) => ({
    subject,
    spans: joined({
      spans: spans.map(span => within({
        span,
        period,
      })).filter(span => span.from < span.to),
      pauseMs: 0,
    }),
  }))
    .filter(({ spans }) => spans.length > 0)
    .sort((
      a,
      b,
    ) => lengthOf(b) - lengthOf(a))
  const pauseMs = parts === undefined ? 0 : (period.to - period.from) / parts

  return {
    ran: ran.slice(
      0,
      most,
    ).map(row => ({
      ...row.subject,
      ms: lengthOf(row),
      spans: joined({
        spans: row.spans,
        pauseMs,
      }).map(span => ({
        from: timeText({ at: span.from }),
        to: timeText({ at: span.to }),
      })),
    })),
    total: ran.length,
    ...(parts === undefined ? {} : {
      running: {
        all: countsAtEnds({
          ran,
          period,
          parts,
        }),
        tasks: countsAtEnds({
          ran: ran.filter(({ subject }) => subject.opens?.task),
          period,
          parts,
        }),
      },
    }),
  }
}
