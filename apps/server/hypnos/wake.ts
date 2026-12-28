import { z } from 'zod'
import { UsageError } from '#cli/define-command.ts'
import { wallTime } from '#schedules/timing.ts'

const LOCAL_MOMENT = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/

export function localWake({
  value,
  timeZone,
}: {
  value: string
  timeZone?: string
}): string {
  const currentZone = Intl.DateTimeFormat().resolvedOptions().timeZone

  if (timeZone !== undefined && timeZone !== currentZone) {
    throw new UsageError({
      message: `The computer timezone is now ${currentZone}`,
      fix: 'read the current timezone and choose the wake moment again',
    })
  }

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
