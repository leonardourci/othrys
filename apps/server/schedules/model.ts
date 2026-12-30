import { z } from 'zod'
import { HARNESSES } from '#agents/providers.ts'

export const HOUR_MS = 60 * 60_000
const MINUTE_PRECISION = -1
const moment = z.iso.datetime({ offset: true })
const localTime = z.iso.time({ precision: MINUTE_PRECISION })
export const weekdays = z.array(z.number().int()
  .min(0)
  .max(6)).min(1)
  .max(7)
export const weekdayTimes = z.array(z.object({
  days: weekdays,
  time: localTime,
})).min(1)
const agent = z.object({
  harness: z.enum(HARNESSES),
  account: z.string().min(1)
    .optional(),
  model: z.string().min(1)
    .optional(),
  effort: z.string().min(1)
    .optional(),
  mode: z.string().min(1)
    .optional(),
  fast: z.boolean().optional(),
})

export const dayInterval = z.number().int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)

const when = z.discriminatedUnion(
  'kind',
  [
    z.object({
      kind: z.literal('once'),
      at: moment,
    }),
    z.object({
      kind: z.literal('interval'),
      firstAt: moment,
      hours: z.number().int()
        .min(1)
        .max(Number.MAX_SAFE_INTEGER),
    }).refine(
      ({
        firstAt,
        hours,
      }) => Number.isFinite(new Date(Date.parse(firstAt) + hours * HOUR_MS).getTime()),
      { message: 'The next interval must fit a supported date' },
    ),
    z.object({
      kind: z.literal('daily'),
      firstDate: z.iso.date(),
      time: localTime,
    }),
    z.object({
      kind: z.literal('every-days'),
      firstDate: z.iso.date(),
      time: localTime,
      days: dayInterval,
    }).refine(
      ({
        firstDate,
        days,
      }) => {
        const next = new Date(firstDate)
        next.setUTCDate(next.getUTCDate() + days)

        return Number.isFinite(next.getTime()) && next.getUTCFullYear() <= 9999
      },
      { message: 'The next day interval must fit a supported date' },
    ),
    z.object({
      kind: z.literal('weekdays'),
      firstDate: z.iso.date(),
      time: localTime,
      days: weekdays,
      also: weekdayTimes.optional(),
    }),
  ],
)
const action = z.discriminatedUnion(
  'kind',
  [
    z.object({
      kind: z.literal('reminder'),
      text: z.string().min(1),
    }),
    z.object({
      kind: z.literal('worker'),
      instructions: z.string().min(1),
      project: z.string().min(1)
        .optional(),
      level: z.string().min(1)
        .optional(),
      agent: agent.optional(),
    }),
  ],
)
export const scheduleSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1),
  titanId: z.string().min(1),
  enabled: z.boolean(),
  generation: z.uuid().optional(),
  activeFrom: moment.optional(),
  when,
  action,
})
export const scheduleRunSchema = z.object({
  noticeQueued: z.boolean().optional(),
  request: scheduleSchema.optional(),
  id: z.uuid(),
  scheduleId: z.uuid(),
  dueAt: moment,
  recordedAt: moment,
  late: z.boolean(),
  generation: z.uuid().optional(),
  localDate: z.iso.date().optional(),
  localTime: localTime.optional(),
  taskId: z.string().min(1)
    .optional(),
  notification: z.enum([
    'queued',
    'held',
  ]).optional(),
  status: z.enum([
    'pending',
    'started',
    'skipped',
    'failed',
    'due',
  ]),
  detail: z.string().optional(),
})

export const scheduleChange = z.discriminatedUnion(
  't',
  [
    z.object({
      t: z.literal('schedule.saved'),
      schedule: scheduleSchema,
    }),
    z.object({
      t: z.literal('schedule.deleted'),
      scheduleId: z.uuid(),
    }),
    z.object({
      t: z.literal('schedule.run'),
      run: scheduleRunSchema,
    }),
  ],
)

export type Schedule = z.infer<typeof scheduleSchema>
export type ScheduleRun = z.infer<typeof scheduleRunSchema>
export type ScheduleChange = z.infer<typeof scheduleChange>
export type ScheduleRunSummary = Omit<ScheduleRun, 'request'>

export function summarizeScheduleRun({ run }: { run: ScheduleRun }): ScheduleRunSummary {
  const summary = { ...run }
  delete summary.request

  return summary
}

export interface ScheduleState {
  schedule?: Schedule
  deleted: boolean
  runs: ScheduleRun[]
  activeRun?: ScheduleRun
}

export function reduceSchedule({
  state,
  change,
}: {
  state: ScheduleState
  change: ScheduleChange
}): ScheduleState {
  switch (change.t) {
    case 'schedule.saved':
      return {
        ...state,
        schedule: change.schedule,
        deleted: false,
      }
    case 'schedule.deleted':
      return {
        ...state,
        deleted: true,
      }
    case 'schedule.run': {
      const existing = state.runs.some(saved => saved.id === change.run.id)
      const updated = state.runs.map(saved => saved.id === change.run.id ? change.run : saved)
      const runs = existing ? updated : [
        ...state.runs,
        change.run,
      ]
      const active = change.run.taskId && [
        'pending',
        'started',
      ].includes(change.run.status)
      let activeRun = state.activeRun

      if (active) {
        activeRun = change.run
      } else if (activeRun?.id === change.run.id) {
        activeRun = undefined
      }

      return {
        ...state,
        runs,
        activeRun,
      }
    }
  }
}
