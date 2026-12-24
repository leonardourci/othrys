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
  }: {
    at: string
    seconds?: boolean
  }) => {
    const date = new Date(at)

    if (Number.isNaN(date.getTime())) {
      return date.toLocaleTimeString()
    }

    return (showSeconds ? seconds : minutes).format(date)
  }
})()

const zoneCity = ({ zone }: { zone: string }) => {
  const plain = zone.split('/').at(-1)!.replaceAll(
    '_',
    ' ',
  )
  // The zone's id has no accents; its English name sometimes spells the city out.
  const name = new Intl.DateTimeFormat(
    'en-US',
    { timeZoneName: 'shortGeneric' },
  ).formatToParts()
    .find(part => part.type === 'timeZoneName')?.value.replace(
      / Time$/,
      '',
    )
  const spelled = name?.normalize('NFD').replace(
    /\p{Diacritic}/gu,
    '',
  )

  return name && spelled === plain ? name : plain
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

const MOMENT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/g

// Othrys writes a reset as a UTC moment; the page shows it in the time of the device.
export const withDeviceTimes = ({ text }: { text: string }) => text.replace(
  MOMENT,
  at => {
    const date = new Date(at)

    if (date.toDateString() === new Date().toDateString()) {
      return clock({ at })
    }

    const weekday = date.toLocaleDateString(
      [],
      { weekday: 'long' },
    )

    return `${weekday} ${clock({ at })}`
  },
)
