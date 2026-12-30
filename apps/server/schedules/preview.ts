import { z } from 'zod'
import { scheduleSchema, dayInterval, weekdays, weekdayTimes, type Schedule } from './model.ts'
import { computerTimezone, scheduleTiming, wallTime } from './timing.ts'
import { MOST_HOURS } from './names.ts'
import { TitanError } from '#store/errors.ts'

const draft = z.object({
  kind: z.enum([
    'once',
    'interval',
    'daily',
    'every-days',
    'weekdays',
  ]),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }),
  hours: z.number().int()
    .min(1)
    .max(MOST_HOURS)
    .optional(),
  days: z.union([
    weekdays,
    dayInterval,
  ]).optional(),
  also: weekdayTimes.optional(),
})

function whenOf({
  kind,
  at,
  date,
  time,
  hours,
  days,
  also,
}: {
  kind: z.infer<typeof draft>['kind']
  at: string
  date: string
  time: string
  hours?: number
  days?: number[] | number
  also?: z.infer<typeof weekdayTimes>
}): Schedule['when'] {
  switch (kind) {
    case 'once':
      return {
        kind,
        at,
      }
    case 'interval':
      return {
        kind,
        firstAt: at,
        hours: hours ?? 1,
      }
    case 'every-days':
      return {
        kind,
        firstDate: date,
        time,
        days: typeof days === 'number' ? days : 0,
      }
    case 'daily':
      return {
        kind,
        firstDate: date,
        time,
      }
    case 'weekdays':
      return {
        kind,
        firstDate: date,
        time,
        days: Array.isArray(days) ? days : [],
        ...also ? { also } : {},
      }
  }
}

export function previewSchedule({
  input,
  now,
}: {
  input: unknown
  now: number
}) {
  const parsed = draft.safeParse(input)

  if (!parsed.success) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `Choose a valid date and time, 1 to ${MOST_HOURS} whole hours, a whole number of days, and weekdays`,
    })
  }

  const {
    kind,
    date,
    time,
    hours,
    days,
    also,
  } = parsed.data
  const at = new Date(wallTime({
    date,
    time,
  })).toISOString()
  const when = whenOf({
    kind,
    at,
    date,
    time,
    hours,
    days,
    also,
  })
  const checked = scheduleSchema.shape.when.safeParse(when)

  if (!checked.success) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Choose at least one weekday and a supported interval',
    })
  }

  if (when.kind === 'once' && Date.parse(when.at) <= now) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'A one-time schedule needs a future date and time',
    })
  }

  const schedule: Schedule = {
    id: '00000000-0000-4000-8000-000000000000',
    title: 'Preview',
    titanId: 'preview',
    enabled: true,
    activeFrom: new Date(now).toISOString(),
    when,
    action: {
      kind: 'reminder',
      text: 'Preview',
    },
  }
  const timing = scheduleTiming({
    schedule,
    runs: [],
    now,
  })

  return {
    when,
    nextRun: timing.next?.at ?? timing.due?.at,
    timezone: computerTimezone(),
  }
}
