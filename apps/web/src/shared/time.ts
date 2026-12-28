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
    timeZone,
  }: {
    at: string
    seconds?: boolean
    timeZone?: string
  }) => {
    const date = new Date(at)

    if (Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString()
    }

    if (timeZone) {
      const formatter = new Intl.DateTimeFormat(
        [],
        {
          ...options,
          timeZone,
          second: showSeconds ? '2-digit' : undefined,
        },
      )

      return formatter.format(date)
    }

    return (showSeconds ? seconds : minutes).format(date)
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
