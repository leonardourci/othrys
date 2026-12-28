import { z } from 'zod'
import { UsageError } from '#cli/define-command.ts'
import { dayAfter, localDate, wallTime } from '#schedules/timing.ts'

const LOCAL_MOMENT = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/

function computerZone({ timeZone }: { timeZone?: string }) {
  const current = Intl.DateTimeFormat().resolvedOptions().timeZone

  if (timeZone !== undefined && timeZone !== current) {
    throw new UsageError({
      message: `The computer timezone is now ${current}`,
      fix: 'read the current timezone and choose the wake moment again',
    })
  }
}

export function nextWake({
  time,
  timeZone,
}: {
  time: string
  timeZone?: string
}): string {
  computerZone({ timeZone })

  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new UsageError({
      message: 'Choose a wake clock time',
      fix: 'use HH:mm in the computer timezone',
    })
  }

  const now = Date.now()
  let date = localDate({ at: now })
  let at = wallTime({
    date,
    time,
  })

  if (at <= now) {
    date = dayAfter({
      date,
      days: 1,
    })
    at = wallTime({
      date,
      time,
    })
  }

  return new Date(at).toISOString()
}

export function localWake({
  value,
  timeZone,
}: {
  value: string
  timeZone?: string
}): string {
  computerZone({ timeZone })

  const match = LOCAL_MOMENT.exec(value)

  if (!match || !z.iso.date().safeParse(match[1]).success) {
    throw new UsageError({
      message: 'The computer-local wake moment needs a valid date and time',
      fix: 'use YYYY-MM-DDTHH:mm in the computer timezone',
    })
  }

  return new Date(wallTime({
    date: match[1]!,
    time: match[2]!,
  })).toISOString()
}
