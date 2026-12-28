const clockFormat = () => new Intl.DateTimeFormat(
  undefined,
  {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
  },
)
const atClock = ({ time }: { time: string }) => new Date(`2000-01-01T${time}:00Z`)

export function formatWakeTime({ time }: { time: string }): string {
  return time ? clockFormat().format(atClock({ time })) : ''
}

const compact = ({ text }: { text: string }) => text.toLocaleLowerCase().replace(
  /[\s.]/g,
  '',
)

export function parseWakeTime({ text }: { text: string }): string | null {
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

export function nextWakeDay({
  time,
  current,
}: {
  time: string
  current: string
}) {
  return time > current ? 'today' : 'tomorrow'
}
