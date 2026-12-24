import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { ranBetween } from '#tasks/times.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Machine, RanRow } from './model.ts'
import { askRuns } from './vitals.ts'

interface Span {
  from: number
  to: number
}

type Subject = Pick<RanRow, 'id' | 'title' | 'opens'>

const TITAN_POINTER = `${TITAN_CARD}/`

// Othrys gives othrys-vitals only this pointer, so titles stay in Othrys.
export const pointerOf = ({
  titan,
  task,
}: {
  titan: string
  task: string
}) => task === TITAN_CARD ? `${TITAN_POINTER}${titan}` : task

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

function pointedAt({ pointer }: { pointer: string }): Subject | undefined {
  const { files } = nativeHome()
  const readable = files.titans().filter(titan => !files.segments({ titan })?.issue)

  if (pointer.startsWith(TITAN_POINTER)) {
    const titan = readable.find(id => id === pointer.slice(TITAN_POINTER.length))

    return titan === undefined ? undefined : titanSubject({ titan })
  }

  const titan = files.locateTask({ task: pointer })?.titan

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

export async function ranOn({
  machine: {
    address,
    reach,
  },
  from,
  to,
  parts,
}: {
  machine: Machine
  from: string
  to: string
  parts?: number
}): Promise<RanRow[]> {
  const here = reach === 'here'
  const asked = askRuns({
    address,
    from,
    to,
  })
  const [
    runs,
    own,
  ] = await Promise.all([
    // Othrys knows its own agents' times on this machine, also without othrys-vitals.
    here ? asked.catch(() => []) : asked,
    here ? ranBetween({
      period: {
        from,
        to,
      },
      now: timeText({ at: Date.now() }),
    }) : undefined,
  ])
  const rows = new Map<string, {
    subject: Subject
    spans: Span[]
  }>()

  for (const row of own?.tasks ?? []) {
    const subject = row.task === TITAN_CARD ? titanSubject(row) : taskSubject(row)
    rows.set(
      subject.id,
      {
        subject,
        spans: row.spans.map(span => ({
          from: Date.parse(span.from),
          to: Date.parse(span.to),
        })),
      },
    )
  }

  for (const run of runs) {
    const pointer = run.ref ?? ''
    const subject = rows.get(pointer)?.subject ?? pointedAt({ pointer }) ?? {
      id: `${pointer} ${run.name}`,
      title: run.name,
    }
    const row = rows.get(subject.id)

    if (row) {
      row.spans.push(run)
    } else {
      rows.set(
        subject.id,
        {
          subject,
          spans: [run],
        },
      )
    }
  }

  const period = {
    from: Date.parse(from),
    to: Date.parse(to),
  }
  const pauseMs = parts === undefined ? 0 : (period.to - period.from) / parts

  return [...rows.values()].map(({
    subject,
    spans,
  }) => {
    const ran = joined({
      spans: spans.map(span => within({
        span,
        period,
      })).filter(span => span.from < span.to),
      pauseMs: 0,
    })

    return {
      ...subject,
      ms: ran.reduce(
        (
          sum,
          span,
        ) => sum + span.to - span.from,
        0,
      ),
      spans: joined({
        spans: ran,
        pauseMs,
      }).map(span => ({
        from: timeText({ at: span.from }),
        to: timeText({ at: span.to }),
      })),
    }
  }).filter(row => row.spans.length > 0)
    .sort((
      a,
      b,
    ) => b.ms - a.ms)
}
