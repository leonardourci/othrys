import type { Schedule } from '#schedules/model.ts'

export function scheduleMoment({
  at,
  timezone,
}: {
  at?: string
  timezone: string
}) {
  if (!at) {
    return 'No next run'
  }

  return new Intl.DateTimeFormat(
    undefined,
    {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    },
  ).format(new Date(at))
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

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

export function repeatText({ when }: { when: Schedule['when'] }) {
  switch (when.kind) {
    case 'once': return 'Once'
    case 'interval': return when.hours === 1 ? 'Every hour' : `Every ${when.hours} hours`
    case 'daily': return `Daily · ${when.time}`
    case 'weekdays': return `${when.days.map(day => WEEKDAYS[day]!.slice(
      0,
      3,
    )).join(', ')} · ${when.time}`
  }
}
