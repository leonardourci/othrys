import { notify } from '#notifications/notifications.service.ts'
import { loadTitan, titanExists } from '#store/store.ts'
import { findProject } from '#projects/read.ts'
import { TitanError } from '#store/errors.ts'
import { readSchedules, RECENT_RUNS, type SavedSchedule } from './read.ts'
import { scheduleTiming } from './timing.ts'
import type { Schedule } from './model.ts'

export function scheduleUnavailable({ schedule }: { schedule: Schedule }): string | undefined {
  if (!titanExists({ titanId: schedule.titanId })) {
    return 'Titan was removed'
  }

  if (schedule.action.kind !== 'worker' || !schedule.action.project) {
    return undefined
  }

  try {
    findProject({
      state: loadTitan({ titanId: schedule.titanId }).state,
      ref: schedule.action.project,
      attached: true,
    })
  } catch (error) {
    if (error instanceof TitanError) {
      return 'Project was removed'
    }

    throw error
  }

  return undefined
}

export function requireScheduleAvailable({ schedule }: { schedule: Schedule }): void {
  if (!titanExists({ titanId: schedule.titanId })) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: 'Titan was not found',
    })
  }

  if (schedule.action.kind === 'worker' && schedule.action.project) {
    findProject({
      state: loadTitan({ titanId: schedule.titanId }).state,
      ref: schedule.action.project,
      attached: true,
    })
  }
}

export function scheduleView({
  saved,
  now,
}: {
  saved: SavedSchedule
  now: number
}) {
  const schedule = saved.schedule
  const issue = saved.issue ?? (schedule && scheduleUnavailable({ schedule }))
  const timing = schedule?.enabled && !issue ? scheduleTiming({
    schedule,
    runs: saved.runs,
    now,
  }) : {}
  const runs = saved.runs.slice(-RECENT_RUNS).reverse()

  return {
    id: saved.id,
    schedule,
    issue,
    runs,
    nextRun: timing.due?.at ?? timing.next?.at,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    before: runs.length === RECENT_RUNS ? runs.at(-1)?.id : undefined,
  }
}

export function scheduleList({
  titanId,
  now,
}: {
  titanId: string
  now: number
}) {
  return readSchedules().filter(saved => scheduleVisible({
    saved,
    titanId,
  }))
    .map(saved => scheduleView({
      saved,
      now,
    }))
}

export function scheduleVisible({
  saved,
  titanId,
}: {
  saved: SavedSchedule
  titanId: string
}): boolean {
  const owner = saved.schedule?.titanId

  return !owner || owner === titanId || !titanExists({ titanId: owner })
}

export function notifyScheduledReminder({
  titanId,
  id,
  title,
  body,
  scheduleId,
  dueAt,
}: {
  titanId: string
  id: string
  title: string
  body: string
  scheduleId: string
  dueAt: string
}) {
  return notify({
    titanId,
    id,
    title,
    body,
    dueAt,
    source: 'reminder',
    target: {
      kind: 'schedule',
      id: scheduleId,
    },
  })
}

export function schedulePage({
  titanId,
  now,
}: {
  titanId: string
  now: number
}) {
  return {
    schedules: scheduleList({
      titanId,
      now,
    }),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

export type SchedulePage = ReturnType<typeof schedulePage>
export type ScheduleView = ReturnType<typeof scheduleView>
