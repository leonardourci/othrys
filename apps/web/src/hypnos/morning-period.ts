import { dayAfter } from '#schedules/timing.ts'
import { clock } from '#web-shared/time.ts'
import { calendarDate } from './clock.ts'
import type { Morning } from './morning-data.ts'

export function morningPeriod({
  morning,
  now,
}: {
  morning: Morning
  now: number
}) {
  const timeZone = morning.details.timeZone
  const browserZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = calendarDate({
    at: now,
    timeZone,
  })
  const from = calendarDate({
    at: Date.parse(morning.range.from),
    timeZone,
  })
  const to = calendarDate({
    at: Date.parse(morning.range.to),
    timeZone,
  })
  const lastNight = to === today && from >= dayAfter({
    date: today,
    days: -1,
  })
  const date = new Intl.DateTimeFormat(
    [],
    {
      timeZone,
      day: 'numeric',
      month: 'short',
    },
  )
  const stamp = ({ at }: { at: string }) => clock({
    at,
    timeZone,
  })
  let period = `${stamp({ at: morning.range.from })} to ${stamp({ at: morning.range.to })}`

  if (!lastNight) {
    const start = date.format(new Date(morning.range.from))
    const end = date.format(new Date(morning.range.to))
    period = `${from === to ? start : `${start} to ${end}`} · ${period}`
  }

  if (timeZone !== browserZone) {
    period += ` · ${timeZone}`
  }

  return {
    period,
    gaps: morning.coverage.gaps.map(gap => `No record from ${stamp({ at: gap.from })} to ${stamp({ at: gap.to })}, the computer may have slept`),
  }
}
