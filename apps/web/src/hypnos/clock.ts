import { useEffect, useMemo, useState } from 'react'
import { dayAfter } from '#schedules/timing.ts'
import type { HypnosPage } from './resource.ts'
import { nextWakeDay } from './time.ts'

const MINUTE_MS = 60_000

export function calendarDate({
  at,
  timeZone,
}: {
  at: number
  timeZone: string
}) {
  const parts = new Intl.DateTimeFormat(
    'en',
    {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    },
  ).formatToParts(new Date(at))
  const values = Object.fromEntries(parts.map(({
    type,
    value,
  }) => [
    type,
    value,
  ]))

  return `${values.year}-${values.month}-${values.day}`
}

export function useNightClock({ page }: {
  page: HypnosPage & { wakePreview?: boolean }
}): HypnosPage {
  const anchor = useMemo(
    () => ({
      server: Date.parse(page.now),
      received: performance.now(),
    }),
    [page.now],
  )
  const [
    , redraw,
  ] = useState(0)
  useEffect(
    () => {
      const timer = setInterval(
        () => redraw(performance.now()),
        MINUTE_MS,
      )

      return () => clearInterval(timer)
    },
    [anchor],
  )
  const now = anchor.server + performance.now() - anchor.received
  const clockNow = new Intl.DateTimeFormat(
    'en-GB',
    {
      timeZone: page.timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ).format(new Date(now))
  let wakeDay = page.wakeDay

  if (page.wakePreview) {
    wakeDay = nextWakeDay({
      time: page.wakeTime,
      current: clockNow,
    })
  } else if (page.night) {
    const today = calendarDate({
      at: now,
      timeZone: page.timeZone,
    })
    const date = calendarDate({
      at: Date.parse(page.night.wakeAt),
      timeZone: page.timeZone,
    })
    wakeDay = date

    if (date === today) {
      wakeDay = 'today'
    }

    if (date === dayAfter({
      date: today,
      days: 1,
    })) {
      wakeDay = 'tomorrow'
    }
  } else if (page.wakeTime) {
    wakeDay = nextWakeDay({
      time: page.wakeTime,
      current: clockNow,
    })
  }

  return {
    ...page,
    clockNow,
    wakeDay,
  }
}
