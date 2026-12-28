import { HOUR_MS } from '#tasks/retention-rules.ts'

export function elapsedTime({
  at,
  now,
}: {
  at: string
  now: number
}): string {
  const elapsed = Math.max(
    0,
    now - Date.parse(at),
  )

  return elapsed < 60_000 ? 'just now' : elapsed < HOUR_MS ? `${Math.floor(elapsed / 60_000)}m ago`
    : elapsed < 24 * HOUR_MS ? `${Math.floor(elapsed / HOUR_MS)}h ago` : `${Math.floor(elapsed / (24 * HOUR_MS))}d ago`
}

export const clock = (() => {
  const options: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
  }
  const minutes = new Intl.DateTimeFormat(
    [],
    options,
  )
  const seconds = new Intl.DateTimeFormat(
    [],
    {
      ...options,
      second: '2-digit',
    },
  )

  return ({
    at,
    seconds: showSeconds = false,
    timezone,
  }: {
    at: string
    seconds?: boolean
    timezone?: string
  }) => {
    const date = new Date(at)

    if (Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString()
    }

    let formatter = showSeconds ? seconds : minutes

    if (timezone) {
      const zonedOptions: Intl.DateTimeFormatOptions = {
        ...options,
        timeZone: timezone,
      }

      if (showSeconds) {
        zonedOptions.second = '2-digit'
      }

      formatter = new Intl.DateTimeFormat(
        undefined,
        zonedOptions,
      )
    }

    return formatter.format(date)
  }
})()

export const momentText = ({
  at,
  now,
}: {
  at: number
  now: number
}) => {
  const date = new Date(at)

  return date.toDateString() === new Date(now).toDateString()
    ? clock({ at: date.toISOString() })
    : date.toLocaleDateString(
      [],
      {
        month: 'short',
        day: 'numeric',
      },
    )
}

const ACCENTED_CITIES: Record<string, string> = { 'Sao Paulo': 'São Paulo' }

const zoneCity = ({ zone }: { zone: string }) => {
  const city = zone.slice(zone.lastIndexOf('/') + 1).replaceAll(
    '_',
    ' ',
  )

  return ACCENTED_CITIES[city] ?? city
}

export const fullTime = ({ at }: { at: string }) => {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions()
  const date = new Date(at).toLocaleString(
    [],
    {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    },
  )

  return `${date}, ${zoneCity({ zone: timeZone })}`
}

const SHOWN_MOMENT = /(\b(?:resets|until) )(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z)/g

export const withDeviceTimes = ({ text }: { text: string }) => text.replace(
  SHOWN_MOMENT,
  (
    match,
    prefix: string,
    at: string,
  ) => {
    const date = new Date(at)

    if (Number.isNaN(date.getTime())) {
      return match
    }

    if (date.toDateString() === new Date().toDateString()) {
      return `${prefix}${clock({ at })}`
    }

    const weekday = date.toLocaleDateString(
      [],
      { weekday: 'long' },
    )

    return `${prefix}${weekday} ${clock({ at })}`
  },
)

const clockFormat = () => new Intl.DateTimeFormat(
  undefined,
  {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  },
)
const atClock = ({ time }: { time: string }) => new Date(`2000-01-01T${time}:00Z`)

export function formatClockTime({ time }: { time: string }): string {
  return time ? clockFormat().format(atClock({ time })) : ''
}

const compact = ({ text }: { text: string }) => text.toLocaleLowerCase().replace(
  /[\s.]/g,
  '',
)

export function parseClockTime({ text }: { text: string }): string | null {
  let clock = compact({ text })
  const digits = new Intl.NumberFormat(
    undefined,
    { useGrouping: false },
  )

  for (let digit = 0; digit < 10; digit++) {
    clock = clock.replaceAll(
      digits.format(digit),
      String(digit),
    )
  }

  const periodAt = ({ time }: { time: string }) => clockFormat().formatToParts(atClock({ time }))
    .find(part => part.type === 'dayPeriod')?.value
  const am = compact({ text: periodAt({ time: '06:00' }) ?? 'am' })
  const pm = compact({ text: periodAt({ time: '18:00' }) ?? 'pm' })
  const morning = clock.includes(am) || clock.includes('am')
  const evening = clock.includes(pm) || clock.includes('pm')

  if (morning && evening) {
    return null
  }

  for (const period of new Set([
    am,
    pm,
    'am',
    'pm',
  ])) {
    clock = clock.replaceAll(
      period,
      '',
    )
  }

  const match = /^(\d{1,2})(?::?(\d{2}))?$/.exec(clock)

  if (!match) {
    return null
  }

  let hour = Number(match[1])
  const minute = Number(match[2] ?? 0)

  if (hour === 24 && minute === 0 && !morning && !evening) {
    hour = 0
  }

  if (minute > 59 || hour > 23) {
    return null
  }

  if (morning || evening) {
    if (hour < 1 || hour > 12) {
      return null
    }

    hour = hour % 12 + (evening ? 12 : 0)
  }

  return `${String(hour).padStart(
    2,
    '0',
  )}:${String(minute).padStart(
    2,
    '0',
  )}`
}

export function calendarDay({
  at,
  timezone,
  now = Date.now(),
}: {
  at: string
  timezone: string
  now?: number
}): string {
  const date = localFields({
    at,
    timezone,
  }).date
  const current = localFields({
    at: new Date(now).toISOString(),
    timezone,
  }).date
  const distance = Math.round((Date.parse(date) - Date.parse(current)) / 86_400_000)

  if (distance === 0) {
    return 'today'
  }

  if (distance === 1) {
    return 'tomorrow'
  }

  if (distance === -1) {
    return 'yesterday'
  }

  const options: Intl.DateTimeFormatOptions = { weekday: 'long' }

  if (Math.abs(distance) >= 7) {
    delete options.weekday
    options.month = 'short'
    options.day = 'numeric'

    if (date.slice(
      0,
      4,
    ) !== current.slice(
      0,
      4,
    )) {
      options.year = 'numeric'
    }
  }

  return new Date(`${date}T12:00:00Z`).toLocaleDateString(
    undefined,
    {
      ...options,
      timeZone: 'UTC',
    },
  )
}

export function localFields({
  at,
  timezone,
}: {
  at: string
  timezone: string
}) {
  const parts = new Intl.DateTimeFormat(
    'en-CA',
    {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ).formatToParts(new Date(at))
  const part = ({ type }: { type: string }) => parts.find(part => part.type === type)!.value

  return {
    date: `${part({ type: 'year' })}-${part({ type: 'month' })}-${part({ type: 'day' })}`,
    time: `${part({ type: 'hour' })}:${part({ type: 'minute' })}`,
  }
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const SOONEST_HOUR_MS = 10 * MINUTE_MS

// The next whole hour on the computer's wall clock, or the one after it when the next is under ten minutes away.
// Only the wall date and time are returned; the server's schedule rules turn them into a moment.
export function nextWholeHour({
  now,
  timezone,
}: {
  now: number
  timezone: string
}) {
  const here = localFields({
    at: new Date(now).toISOString(),
    timezone,
  })
  const minute = Number(here.time.slice(3))
  const remaining = HOUR_MS - minute * MINUTE_MS - now % MINUTE_MS
  const wall = Date.parse(`${here.date}T${here.time.slice(
    0,
    2,
  )}:00:00Z`) + (remaining < SOONEST_HOUR_MS ? 2 : 1) * HOUR_MS
  const next = new Date(wall).toISOString()

  return {
    date: next.slice(
      0,
      10,
    ),
    time: next.slice(
      11,
      16,
    ),
  }
}

export function wallPassed({
  date,
  time,
  now,
  timezone,
}: {
  date: string
  time: string
  now: number
  timezone: string
}): boolean {
  if (!time) {
    return false
  }

  const here = localFields({
    at: new Date(now).toISOString(),
    timezone,
  })

  return `${date}T${time}` <= `${here.date}T${here.time}`
}
