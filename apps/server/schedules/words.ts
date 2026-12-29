import type { Schedule } from './model.ts'
import { localDate } from './timing.ts'

const DAYS = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
]
const CLOCK_LENGTH = 'HH:MM'.length

function localClock({ at }: { at: number }): string {
  return new Date(at).toTimeString()
    .slice(
      0,
      CLOCK_LENGTH,
    )
}

export function whenWords({ when }: Pick<Schedule, 'when'>): string {
  switch (when.kind) {
    case 'once': {
      const at = Date.parse(when.at)

      return `once on ${localDate({ at })} at ${localClock({ at })}`
    }
    case 'interval': return when.hours === 1 ? 'every hour' : `every ${when.hours} hours`
    case 'daily': return `every day at ${when.time}`
    case 'weekdays': return [
      when,
      ...when.also ?? [],
    ].map(({
      days,
      time,
    }) => `${days.map(day => DAYS[day]).join(', ')} at ${time}`).join('; ')
  }
}

export function actionWords({ action }: Pick<Schedule, 'action'>): string {
  if (action.kind === 'reminder') {
    return 'message to you'
  }

  return action.project ? `new worker in ${action.project}` : 'new worker'
}
