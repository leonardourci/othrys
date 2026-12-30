import { HOUR_MS, type Schedule, type ScheduleRun } from './model.ts'

const MINUTE_MS = 60_000
const DAY_HOURS = 24
const WEEK_DAYS = 7
const CLOCK_GAP_MINUTES = 48 * 60
const DAY_MS = DAY_HOURS * HOUR_MS
const CLOCK_LENGTH = 'HH:MM'.length

export function computerTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function localDate({ at }: { at: number }): string {
  const date = new Date(at)

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
    2,
    '0',
  )}-${String(date.getDate()).padStart(
    2,
    '0',
  )}`
}

export function localClock({ at }: { at: number }): string {
  return new Date(at).toTimeString()
    .slice(
      0,
      CLOCK_LENGTH,
    )
}

export function everyDayInstead({
  schedule,
  runs,
}: {
  schedule: Schedule
  runs: ScheduleRun[]
}): Schedule {
  const {
    when,
    activeFrom,
    generation,
  } = schedule

  if (when.kind !== 'interval' || when.hours !== DAY_HOURS) {
    return schedule
  }

  const first = Date.parse(when.firstAt)
  const last = runs.filter(run => run.generation === generation).at(-1)
  const daily: Schedule = {
    ...schedule,
    when: {
      kind: 'daily',
      firstDate: localDate({ at: first }),
      time: last?.localTime ?? localClock({ at: last ? Date.parse(last.dueAt) : first }),
    },
  }
  const startsAtFirst = activeFrom && Date.parse(activeFrom) <= first
  const firstWholeMinute = first - first % MINUTE_MS

  if (startsAtFirst) {
    daily.activeFrom = new Date(Math.min(
      Date.parse(activeFrom),
      firstWholeMinute,
    )).toISOString()
  }

  return daily
}

export function dayAfter({
  date,
  days,
}: {
  date: string
  days: number
}): string {
  const day = new Date(`${date}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() + days)

  return day.toISOString().slice(
    0,
    10,
  )
}

export function wallTime({
  date,
  time,
}: {
  date: string
  time: string
}): number {
  const at = new Date(`${date}T${time}:00`).getTime()

  if (localDate({ at }) === date && new Date(at).getHours() === Number(time.slice(
    0,
    2,
  )) && new Date(at).getMinutes() === Number(time.slice(3))) {
    return at
  }

  const wanted = `${date}T${time}`
  let first = at

  for (let minute = 0; minute < CLOCK_GAP_MINUTES; minute++) {
    const previous = first - MINUTE_MS
    const previousTime = new Date(previous)
    const wall = `${localDate({ at: previous })}T${String(previousTime.getHours()).padStart(
      2,
      '0',
    )}:${String(previousTime.getMinutes()).padStart(
      2,
      '0',
    )}`

    if (wall < wanted) {
      return first
    }

    first = previous
  }

  return at
}

export interface Occurrence {
  at: string
  localDate?: string
  localTime?: string
  missed?: boolean
}

const EVERY_DAY = Array.from(
  { length: WEEK_DAYS },
  (
    _,
    day,
  ) => day,
)

function slotsOf({ when }: { when: Extract<Schedule['when'], { kind: 'daily' | 'weekdays' | 'every-days' }> }) {
  const {
    kind,
    time,
  } = when

  if (kind !== 'weekdays') {
    return [
      {
        days: EVERY_DAY,
        time,
      },
    ]
  }

  return [
    {
      days: when.days,
      time,
    },
    ...when.also ?? [],
  ]
}

export function scheduleTiming({
  schedule,
  runs,
  now,
}: {
  schedule: Schedule
  runs: ScheduleRun[]
  now: number
}): {
  due?: Occurrence
  next?: Occurrence
} {
  const activeFrom = schedule.activeFrom ? Date.parse(schedule.activeFrom) : -Infinity
  const when = schedule.when
  const previous = runs.filter(run => run.generation === schedule.generation).at(-1)

  if (when.kind === 'once') {
    if (previous || Date.parse(when.at) < activeFrom) {
      return {}
    }

    const occurrence = { at: new Date(when.at).toISOString() }

    return Date.parse(occurrence.at) <= now ? { due: occurrence } : { next: occurrence }
  }

  if (when.kind === 'interval') {
    const origin = Date.parse(when.firstAt)
    const interval = when.hours * HOUR_MS
    const first = origin + Math.max(
      0,
      Math.ceil((activeFrom - origin) / interval),
    ) * interval
    const last = previous ? Date.parse(previous.dueAt) : first - interval
    const latest = origin + Math.floor((now - origin) / interval) * interval
    const nextAt = Math.max(
      first,
      latest + interval,
      last + interval,
    )
    const next = { at: new Date(nextAt).toISOString() }

    if (latest >= first && latest > last) {
      return {
        due: {
          at: new Date(latest).toISOString(),
          missed: latest > Math.max(
            first,
            last + interval,
          ),
        },
        next,
      }
    }

    return { next }
  }

  const slots = slotsOf({ when })
  const today = localDate({ at: now })
  const lastDate = previous && (previous.localDate ?? localDate({ at: Date.parse(previous.dueAt) }))
  const last = lastDate ? `${lastDate}T${previous.localTime ?? when.time}` : ''
  const occurrencesOn = ({ date }: { date: string }) => slots
    .filter(slot => slot.days.includes(new Date(`${date}T12:00:00Z`).getUTCDay()))
    .map(slot => slot.time)
    .sort()
    .filter(time => date >= when.firstDate && `${date}T${time}` > last)
    .map(time => ({
      localDate: date,
      localTime: time,
      at: wallTime({
        date,
        time,
      }),
    }))
    .filter(({ at }) => at >= activeFrom)
  const occurrence = ({
    at,
    ...local
  }: ReturnType<typeof occurrencesOn>[number]): Occurrence => ({
    at: new Date(at).toISOString(),
    ...local,
  })
  const dayStep = when.kind === 'every-days' ? when.days : 1

  const dates = ({
    from,
    step,
  }: {
    from: string
    step: number
  }) => {
    if (when.kind === 'every-days') {
      const origin = Date.parse(`${when.firstDate}T12:00:00Z`)
      const elapsedDays = (Date.parse(`${from}T12:00:00Z`) - origin) / DAY_MS
      const periods = elapsedDays / dayStep
      const aligned = step < 0 ? Math.floor(periods) : Math.ceil(periods)

      return [
        0,
        1,
      ].map(index => new Date(origin + (aligned + index * step) * dayStep * DAY_MS))
        .filter(date => date.getUTCFullYear() >= 0 && date.getUTCFullYear() <= 9999)
        .map(date => date.toISOString().slice(
          0,
          10,
        ))
    }

    return Array.from(
      { length: WEEK_DAYS + 1 },
      (
        _,
        index,
      ) => dayAfter({
        date: from,
        days: index * step,
      }),
    )
  }

  const due = dates({
    from: today,
    step: -1,
  }).flatMap(date => occurrencesOn({ date }).reverse())
    .find(({ at }) => at <= now)
  const first = [
    today,
    when.firstDate,
    lastDate ?? '',
    schedule.activeFrom ? localDate({ at: activeFrom }) : '',
  ].sort().at(-1)!
  const next = dates({
    from: first,
    step: 1,
  }).flatMap(date => occurrencesOn({ date }))
    .find(({ at }) => at > now)

  return {
    due: due && occurrence(due),
    next: next && occurrence(next),
  }
}
