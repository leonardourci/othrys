import type { Schedule } from '#schedules/model.ts'
import { calendarDay, clock, formatClockTime, WEEKDAYS } from '#web-shared/time.ts'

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

const DAY_SETS = {
  every: '0123456',
  working: '12345',
}
const shortDay = ({ day }: { day: number }) => WEEKDAYS[day]!.slice(
  0,
  3,
)

export function daysText({ days }: { days: number[] }): string {
  switch (days.join('')) {
    case DAY_SETS.every: return 'day'
    case DAY_SETS.working: return `${shortDay({ day: 1 })}–${shortDay({ day: 5 })}`
    default: return days.map(day => shortDay({ day })).join(', ')
  }
}

export const intervalText = ({ hours }: { hours: number }) => hours === 1 ? 'Every hour' : `Every ${hours} hours`

export function repeatText({ when }: { when: Schedule['when'] }) {
  switch (when.kind) {
    case 'once': return 'Once'
    case 'interval': return intervalText(when)
    case 'daily': return `Every day ${formatClockTime({ time: when.time })}`
    case 'weekdays': return [
      when,
      ...when.also ?? [],
    ].map(({
      days,
      time,
    }) => `${days.length === WEEKDAYS.length ? 'Every day' : daysText({ days })} ${formatClockTime({ time })}`).join(' · ')
  }
}
