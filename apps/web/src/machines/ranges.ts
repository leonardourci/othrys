import { RANGE_MS } from '#machines/model.ts'
import { clock } from '#web-shared/time.ts'

export const MINUTE_MS = 60_000
const HOUR_MS = RANGE_MS.hour
const DAY_MS = RANGE_MS.day
export const MONTH_MS = RANGE_MS.month

export const RANGES = [
  {
    value: 'hour',
    label: 'Hour',
    ms: HOUR_MS,
    last: '1h',
    mark: 10 * MINUTE_MS,
  },
  {
    value: 'six-hours',
    label: '6 hours',
    ms: RANGE_MS.sixHours,
    last: '6h',
    mark: HOUR_MS,
  },
  {
    value: 'day',
    label: 'Day',
    ms: DAY_MS,
    last: '1d',
    mark: 3 * HOUR_MS,
  },
  {
    value: 'month',
    label: '30 days',
    ms: MONTH_MS,
    last: '30d',
    mark: 4 * DAY_MS,
  },
  {
    value: 'all',
    label: 'All time',
    ms: MONTH_MS,
    last: '30d',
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

const SHARE_BEFORE_MOMENT = 0.9

export const rangeReaching = ({
  at,
  now,
}: {
  at: number
  now: number
}): RangeId => RANGES.find(({ ms }) => now - at < ms * SHARE_BEFORE_MOMENT)?.value ?? 'all'

export function filledRange({
  range,
  watchedMs,
}: {
  range: RangeId
  watchedMs: number
}): RangeId {
  const ids = RANGES.map(({ value }) => value)
  const filled = RANGES.findLastIndex(({ ms }) => ms <= watchedMs)

  return ids[Math.min(
    ids.indexOf(range),
    Math.max(
      0,
      filled,
    ),
  )]!
}

export const isLong = ({ id }: { id: RangeId }) => id === 'month' || id === 'all'

export const dayText = ({ at }: { at: number }) => new Date(at).toLocaleDateString(
  [],
  {
    month: 'short',
    day: 'numeric',
  },
)

const clockText = ({ at }: { at: number }) => clock({ at: new Date(at).toISOString() })

const dayAndClockText = ({ at }: { at: number }) => `${dayText({ at })}, ${clockText({ at })}`

export function sinceText({ at }: { at: string }): string {
  const since = Date.parse(at)
  const isToday = dayText({ at: since }) === dayText({ at: Date.now() })

  return isToday ? clockText({ at: since }) : dayAndClockText({ at: since })
}

export const momentText = ({
  at,
  range,
}: {
  at: number
  range: RangeId
}) => isLong({ id: range }) ? dayAndClockText({ at }) : clockText({ at })

export function spanText({
  span: {
    from,
    to,
  },
  range,
}: {
  span: Span
  range: RangeId
}): string {
  const sameDay = dayText({ at: from }) === dayText({ at: to })
  const end = sameDay ? clockText({ at: to }) : momentText({
    at: to,
    range,
  })

  return `${momentText({
    at: from,
    range,
  })} to ${end}`
}

const SECOND_MS = 1000
const MINUTES_PER_HOUR = 60
const LONGEST_IN_MINUTES = 90

export function tookText({ ms }: { ms: number }): string {
  const minutes = Math.round(ms / MINUTE_MS)

  if (ms < MINUTE_MS) {
    return `${Math.round(ms / SECOND_MS)} s`
  }

  return minutes < LONGEST_IN_MINUTES ? `${minutes} min` : `${Math.round(minutes / MINUTES_PER_HOUR)} h`
}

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
