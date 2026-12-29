import { loadTitan, titanExists } from '#store/store.ts'
import { findProject } from '#projects/read.ts'
import { TitanError } from '#store/errors.ts'
import { readSchedules, type SavedSchedule } from './read.ts'
import { computerTimezone, scheduleTiming } from './timing.ts'
import { TITAN_REMOVED } from './names.ts'
import { listedWords } from './words.ts'
import { summarizeScheduleRun, type Schedule } from './model.ts'

const PAGE_RECENT_RUNS = 5

export function scheduleUnavailable({ schedule }: { schedule: Schedule }): string | undefined {
  if (!titanExists({ titanId: schedule.titanId })) {
    return TITAN_REMOVED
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
  const timing = schedule?.enabled && !issue && !saved.deleted ? scheduleTiming({
    schedule,
    runs: saved.runs,
    now,
  }) : {}
  const runs = saved.runs.slice(-1).map(run => summarizeScheduleRun({ run }))

  return {
    id: saved.id,
    schedule,
    issue,
    runs,
    nextRun: timing.due?.at ?? timing.next?.at,
    timezone: computerTimezone(),
    before: saved.runs.length > 1 ? runs[0]?.id : undefined,
  }
}

function visibleSchedules({ titanId }: { titanId: string }) {
  return readSchedules().filter(saved => scheduleVisible({
    saved,
    titanId,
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

export function deletedSchedules({
  titanId,
  now,
}: {
  titanId: string
  now: number
}) {
  return readSchedules({ deleted: true })
    .filter(saved => saved.deleted && saved.schedule?.titanId === titanId)
    .map(saved => scheduleView({
      saved,
      now,
    }))
}

export function scheduleList({
  titanId,
  now,
}: {
  titanId: string
  now: number
}) {
  const list = visibleSchedules({ titanId }).map(saved => listedWords({
    entry: scheduleView({
      saved,
      now,
    }),
  }))

  return {
    timezone: computerTimezone(),
    list: list.length ? list : 'none: no schedules',
  }
}

export function schedulePage({
  titanId,
  now,
}: {
  titanId: string
  now: number
}) {
  const saved = visibleSchedules({ titanId })
  const recent = saved.flatMap(entry => entry.runs)
    .sort((
      left,
      right,
    ) => right.recordedAt.localeCompare(left.recordedAt))
    .slice(
      0,
      PAGE_RECENT_RUNS,
    )
    .map(run => summarizeScheduleRun({ run }))

  return {
    schedules: saved.map(entry => scheduleView({
      saved: entry,
      now,
    })),
    recent,
    timezone: computerTimezone(),
  }
}

export type SchedulePage = ReturnType<typeof schedulePage>
export type ScheduleView = ReturnType<typeof scheduleView>
