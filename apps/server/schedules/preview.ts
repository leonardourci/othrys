import { z } from 'zod'
import { scheduleSchema, type Schedule } from './model.ts'
import { scheduleTiming, wallTime } from './timing.ts'
import { TitanError } from '#store/errors.ts'

const draft = z.object({
  kind: z.enum([
    'once',
    'interval',
    'daily',
    'weekdays',
  ]),
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }),
  hours: z.number().int()
    .min(1)
    .optional(),
  days: z.array(z.number().int()
    .min(0)
    .max(6)).min(1)
    .optional(),
})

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
      message: 'Choose a valid date, time, whole-hour interval and weekdays',
    })
  }

  const {
    kind,
    date,
    time,
    hours,
    days,
  } = parsed.data
  let when: Schedule['when']
  const at = new Date(wallTime({
    date,
    time,
  })).toISOString()

  switch (kind) {
    case 'once': when = {
      kind,
      at,
    }; break
    case 'interval': when = {
      kind,
      firstAt: at,
      hours: hours ?? 1,
    }; break
    case 'daily': when = {
      kind,
      firstDate: date,
      time,
    }; break
    case 'weekdays': when = {
      kind,
      firstDate: date,
      time,
      days: days ?? [],
    }; break
  }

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
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}
