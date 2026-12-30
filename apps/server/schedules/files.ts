import { requirePremiumRequest } from '#accounts/premium-request.ts'
import { schedulesChanged } from './changes.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appendLog, type LogFact } from '#store/log.ts'
import { othrysHome, syncDirectory } from '#store/storage.ts'
import { taskFolderName } from '#store/task-index.ts'
import { TitanError } from '#store/errors.ts'
import { ownerActor } from '#titan/actors.ts'
import { requireScheduleAvailable } from './schedules.service.ts'
import { reduceSchedule, scheduleSchema, summarizeScheduleRun, type Schedule, type ScheduleChange } from './model.ts'
import { appendRun } from './run-folders.ts'
import { MOST_HOURS } from './names.ts'
import { readSchedules, readScheduleFolder, saveScheduleSnapshot, RECENT_RUNS, type SavedSchedule } from './read.ts'

export function scheduleById({ id }: { id: string }): SavedSchedule {
  const found = readSchedules().find(saved => saved.id === id)

  if (!found) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `Schedule ${id} was not found`,
    })
  }

  return found
}

export function recordSchedule({
  saved,
  change,
  actor,
  now,
}: {
  saved: SavedSchedule
  change: ScheduleChange
  actor: string
  now: number
}): SavedSchedule {
  if (existsSync(join(
    saved.folder,
    'schedule.log',
  ))) {
    saved = readScheduleFolder({
      folder: saved.folder,
      id: saved.id,
    })
  }

  if (saved.issue) {
    throw new TitanError({
      code: 'SCHEDULE_LOG',
      message: saved.issue,
    })
  }

  let by: LogFact['by'] = 'worker'

  if (actor === 'othrys') {
    by = 'daemon'
  } else if (actor === 'titan') {
    by = 'titan'
  } else if (ownerActor({ actor })) {
    by = 'owner'
  }

  const fact = {
    at: new Date(now).toISOString(),
    by,
    actor,
    id: randomUUID(),
  }
  const recorded: ScheduleChange = change.t === 'schedule.run' ? {
    ...change,
    run: summarizeScheduleRun({ run: change.run }),
  } : change
  const position = appendLog({
    path: join(
      saved.folder,
      'schedule.log',
    ),
    after: saved.position,
    entries: [
      {
        ...recorded,
        ...fact,
      },
    ],
  })

  if (change.t === 'schedule.run') {
    appendRun({
      folder: saved.folder,
      run: change.run,
      fact,
    })
  }

  const state = reduceSchedule({
    state: saved,
    change: recorded,
  })
  const next = {
    ...saved,
    ...state,
    runs: state.runs.slice(-RECENT_RUNS),
    position,
  }
  saveScheduleSnapshot({
    saved: next,
    now,
  })
  schedulesChanged()

  return next
}

export function saveSchedule({
  input,
  actor,
  now,
  preserveTime = false,
  mostHours = MOST_HOURS,
  ask,
  message,
}: {
  input: unknown
  actor: string
  now: number
  preserveTime?: boolean
  mostHours?: number
  ask?: string
  message?: string
}): Schedule {
  const parsed = scheduleSchema.safeParse(input)

  if (!parsed.success) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    })
  }

  const schedule = parsed.data
  const existing = readSchedules({ deleted: true }).find(saved => saved.id === schedule.id)

  const sameTime = existing?.schedule && isDeepStrictEqual(
    existing.schedule.when,
    schedule.when,
  )
  const sameAction = existing?.schedule && isDeepStrictEqual(
    existing.schedule.action,
    schedule.action,
  )
  const switchesOn = schedule.enabled && !existing?.schedule?.enabled
  const needsRequest = !sameAction || !sameTime || switchesOn || existing?.deleted

  if (schedule.action.kind === 'worker' && needsRequest) {
    requirePremiumRequest({
      titanId: schedule.titanId,
      actor,
      at: new Date(now).toISOString(),
      level: schedule.action.level,
      ...schedule.action.agent,
      ask,
      message,
    })
  }

  if (existing?.issue) {
    throw new TitanError({
      code: 'SCHEDULE_LOG',
      message: existing.issue,
    })
  }

  requireScheduleAvailable({ schedule })

  if (!sameTime && schedule.when.kind === 'interval' && schedule.when.hours > mostHours) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `Choose at most ${mostHours} hours between two runs, or weekdays`,
    })
  }

  if ((!preserveTime || !sameTime) && schedule.when.kind === 'once'
    && Date.parse(schedule.when.at) < now) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Choose a future date and time for this one-time schedule',
    })
  }

  const activates = !sameTime || existing?.deleted
    || !existing?.schedule?.enabled && schedule.enabled
  const activeFrom = activates ? new Date(now).toISOString() : existing?.schedule?.activeFrom

  if (activeFrom) {
    schedule.activeFrom = activeFrom
  } else {
    delete schedule.activeFrom
  }

  const generation = sameTime ? existing.schedule?.generation : randomUUID()

  if (generation) {
    schedule.generation = generation
  } else {
    delete schedule.generation
  }

  const folder = join(
    othrysHome(),
    'schedules',
    taskFolderName({
      task: `task-${schedule.id}`,
      at: new Date(now).toISOString(),
    }),
  )
  const saved = existing ?? {
    id: schedule.id,
    folder,
    position: {
      bytes: 0,
      n: 0,
    },
    deleted: false,
    runs: [],
  }
  recordSchedule({
    saved,
    actor,
    now,
    change: {
      t: 'schedule.saved',
      schedule,
    },
  })

  return schedule
}

export function deleteSchedule({
  id,
  actor,
  now,
}: {
  id: string
  actor: string
  now: number
}): void {
  const saved = readSchedules().find(item => item.id === id)

  if (!saved) {
    return
  }

  if (saved.issue) {
    renameSync(
      saved.folder,
      join(
        dirname(saved.folder),
        `.deleted-${saved.id}-${randomUUID()}`,
      ),
    )
    syncDirectory({ dir: dirname(saved.folder) })
    schedulesChanged()

    return
  }

  recordSchedule({
    saved,
    actor,
    now,
    change: {
      t: 'schedule.deleted',
      scheduleId: id,
    },
  })
}
