import { z } from 'zod'
import { HARNESSES } from '#agents/providers.ts'

const MINUTE_PRECISION = -1
const moment = z.iso.datetime({ offset: true })
const localTime = z.iso.time({ precision: MINUTE_PRECISION })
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
      hours: z.number().positive()
        .finite(),
    }),
    z.object({
      kind: z.literal('daily'),
      firstDate: z.iso.date(),
      time: localTime,
    }),
    z.object({
      kind: z.literal('weekdays'),
      firstDate: z.iso.date(),
      time: localTime,
      days: z.array(z.number().int()
        .min(0)
        .max(6)).min(1)
        .max(7),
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
const schedule = z.object({
  id: z.uuid(),
  title: z.string().min(1),
  titanId: z.string().min(1),
  enabled: z.boolean(),
  when,
  action,
})
const run = z.object({
  id: z.uuid(),
  scheduleId: z.uuid(),
  dueAt: moment,
  recordedAt: moment,
  late: z.boolean(),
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
      schedule,
    }),
    z.object({
      t: z.literal('schedule.deleted'),
      scheduleId: z.uuid(),
    }),
    z.object({
      t: z.literal('schedule.run'),
      run,
    }),
  ],
)

type Schedule = z.infer<typeof schedule>
type ScheduleRun = z.infer<typeof run>
export type ScheduleChange = z.infer<typeof scheduleChange>

export interface ScheduleState {
  schedule?: Schedule
  deleted: boolean
  runs: ScheduleRun[]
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

      if (!existing) {
        return {
          ...state,
          runs: [
            ...state.runs,
            change.run,
          ],
        }
      }

      return {
        ...state,
        runs: state.runs.map(saved => saved.id === change.run.id ? change.run : saved),
      }
    }
  }
}
