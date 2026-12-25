import { clock } from '#web-shared/time.ts'

export const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
export const MONTH_MS = 30 * DAY_MS

export const RANGES = [
  {
    value: 'hour',
    label: 'Hour',
    ms: HOUR_MS,
    mark: 10 * MINUTE_MS,
  },
  {
    value: 'six-hours',
    label: '6 hours',
    ms: 6 * HOUR_MS,
    mark: HOUR_MS,
  },
  {
    value: 'day',
    label: 'Day',
    ms: DAY_MS,
    mark: 3 * HOUR_MS,
  },
  {
    value: 'month',
    label: '30 days',
    ms: MONTH_MS,
    mark: 4 * DAY_MS,
  },
  {
    value: 'all',
    label: 'All time',
    ms: MONTH_MS,
    mark: 4 * DAY_MS,
  },
] as const

type Range = (typeof RANGES)[number]
export type RangeId = Range['value']

export interface Span {
  from: number
  to: number
}

export const momentIn = ({
  at,
  span,
}: {
  at?: number
  span: Span
}) => at !== undefined && at >= span.from && at < span.to ? at : undefined

export const rangeOf = ({ id }: { id: RangeId }): Range => RANGES.find(range => range.value === id)!

export const isLong = ({ id }: { id: RangeId }) => id === 'month' || id === 'all'

export const dayText = ({ at }: { at: number }) => new Date(at).toLocaleDateString(
  [],
  {
    month: 'short',
    day: 'numeric',
  },
)

const clockText = ({ at }: { at: number }) => clock({ at: new Date(at).toISOString() })

export const momentText = ({
  at,
  range,
}: {
  at: number
  range: RangeId
}) => isLong({ id: range }) ? `${dayText({ at })}, ${clockText({ at })}` : clockText({ at })

const hourText = ({ at }: { at: number }) => new Date(at).toLocaleTimeString(
  [],
  { hour: 'numeric' },
)

const markText = ({
  at,
  range,
}: {
  at: number
  range: RangeId
}) => {
  if (isLong({ id: range })) {
    return dayText({ at })
  }

  return range === 'hour' ? clockText({ at }) : hourText({ at })
}

export interface TimeMark {
  at: number
  left: number
  text: string
}

export function timeMarks({
  span,
  range,
}: {
  span: Span
  range: RangeId
}): TimeMark[] {
  const step = rangeOf({ id: range }).mark
  const zone = new Date(span.to).getTimezoneOffset() * MINUTE_MS
  const marks: TimeMark[] = []

  for (let at = Math.ceil((span.from - zone) / step) * step + zone; at < span.to; at += step) {
    marks.push({
      at,
      left: (at - span.from) / (span.to - span.from) * 100,
      text: markText({
        at,
        range,
      }),
    })
  }

  return marks
}
