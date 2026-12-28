import type { Schedule } from '#schedules/model.ts'
import { calendarDay, clock, formatClockTime } from '#web-shared/time.ts'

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

  return `${calendarDay({
    at,
    timezone,
  })} at ${clock({
    at,
    timezone,
  })}`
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

export function repeatText({
  when,
  timezone,
}: {
  when: Schedule['when']
  timezone: string
}) {
  switch (when.kind) {
    case 'once': return `Once at ${clock({
      at: when.at,
      timezone,
    })}`
    case 'interval': return when.hours === 1 ? 'Every hour' : `Every ${when.hours} hours`
    case 'daily': return `Daily at ${formatClockTime({ time: when.time })}`
    case 'weekdays': return `${when.days.map(day => WEEKDAYS[day]!.slice(
      0,
      3,
    )).join(', ')} at ${formatClockTime({ time: when.time })}`
  }
}
