import { HOUR_MS, type Schedule, type ScheduleRun } from './model.ts'

const MINUTE_MS = 60_000
const WEEK_DAYS = 7
const CLOCK_GAP_MINUTES = 48 * 60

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
  missed?: boolean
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

  const today = localDate({ at: now })
  const previousDate = previous ? localDate({ at: Date.parse(previous.dueAt) }) : undefined
  const lastDate = previous?.localDate ?? previousDate
  const eligible = ({ date }: { date: string }) => date >= when.firstDate
    && (!lastDate || date > lastDate)
    && (when.kind !== 'weekdays' || when.days.includes(new Date(`${date}T12:00:00Z`).getUTCDay()))
  let due: Occurrence | undefined

  for (let days = 0; days <= WEEK_DAYS; days++) {
    const date = dayAfter({
      date: today,
      days: -days,
    })
    const at = wallTime({
      date,
      time: when.time,
    })

    if (eligible({ date }) && at >= activeFrom && at <= now) {
      due = {
        at: new Date(at).toISOString(),
        localDate: date,
      }
      break
    }
  }

  let first = [
    today,
    when.firstDate,
    ...(schedule.activeFrom ? [localDate({ at: activeFrom })] : []),
  ].sort().at(-1)!

  if (lastDate && first <= lastDate) {
    first = dayAfter({
      date: lastDate,
      days: 1,
    })
  }

  for (let days = 0; days <= WEEK_DAYS; days++) {
    const date = dayAfter({
      date: first,
      days,
    })
    const at = wallTime({
      date,
      time: when.time,
    })

    if (eligible({ date }) && at >= activeFrom && at > now) {
      return {
        due,
        next: {
          at: new Date(at).toISOString(),
          localDate: date,
        },
      }
    }
  }

  return { due }
}
