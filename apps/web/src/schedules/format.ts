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

export const dayIntervalText = ({ days }: { days: number }) => days === 1 ? 'Every day' : `Every ${days} days`

export function repeatText({ when }: { when: Schedule['when'] }) {
  switch (when.kind) {
    case 'once': return 'Once'
    case 'interval': return intervalText(when)
    case 'every-days': return `${dayIntervalText(when)} ${formatClockTime({ time: when.time })}`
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

export function hasRun({ entry }: { entry: ScheduleView }): boolean {
  const { schedule } = entry
  const [last] = entry.runs

  return schedule?.when.kind === 'once' && !!last && last.status !== 'pending'
    && Date.parse(last.dueAt) >= Date.parse(schedule.when.at)
}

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

    const waitsToStart = entry.runs[0]?.status === 'pending'
    const missed = !nextRun && !waitsToStart && Date.parse(when.at) <= Date.now()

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
