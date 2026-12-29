import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import { calendarDay, clock, formatClockTime, WEEKDAYS } from '#web-shared/time.ts'

export function scheduleMoment({
  at,
  timezone,
}: {
  at: string
  timezone: string
}) {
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
    case DAY_SETS.every: return 'Every day'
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
    }) => `${daysText({ days })} ${formatClockTime({ time })}`).join(' · ')
  }
}

// A one-time schedule whose time came: it ran, was skipped or failed, and stands in History.
export function hasRun({ entry }: { entry: ScheduleView }): boolean {
  const { schedule } = entry
  const [last] = entry.runs

  return schedule?.when.kind === 'once' && !!last && last.status !== 'pending'
    && Date.parse(last.dueAt) >= Date.parse(schedule.when.at)
}

// The time said once: a repeating schedule by its rhythm, a single one by its moment.
export function whenText({
  entry,
  when,
}: {
  entry: ScheduleView
  when: Schedule['when']
}): string {
  const {
    nextRun,
    timezone,
  } = entry

  if (when.kind === 'once') {
    const moment = scheduleMoment({
      at: when.at,
      timezone,
    })

    if (hasRun({ entry })) {
      return `Ran ${moment}`
    }

    // Its time passed while it was off, and switching it on does not bring that back.
    const missed = !nextRun && Date.parse(when.at) <= Date.now()

    return missed ? `Missed ${moment}` : moment
  }

  const rhythm = repeatText({ when })

  if (when.kind !== 'interval' || !nextRun) {
    return rhythm
  }

  const day = calendarDay({
    at: nextRun,
    timezone,
  })

  return `${rhythm}, next ${day === 'today' ? '' : `${day} `}at ${clock({
    at: nextRun,
    timezone,
  })}`
}
