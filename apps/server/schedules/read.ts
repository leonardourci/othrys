import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { readLog, type LogPosition } from '#store/log.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { reduceSchedule, summarizeScheduleRun, scheduleChange, scheduleSchema, scheduleRunSchema, type ScheduleChange, type ScheduleRun, type ScheduleState } from './model.ts'
import { everyDayInstead, scheduleTiming } from './timing.ts'

const SCHEDULE_FOLDER = /^\d{4}-\d{2}-\d{2}-\d{4}--([0-9a-f-]{36})$/
export const RECENT_RUNS = 50
const SNAPSHOT_VERSION = 5
const empty = (): ScheduleState => ({
  deleted: false,
  runs: [],
})
const snapshotSchema = scheduleSchema.omit({
  id: true,
  generation: true,
  activeFrom: true,
}).extend({
  deleted: z.boolean(),
  runs: z.array(scheduleRunSchema).max(RECENT_RUNS),
  technical: scheduleSchema.pick({
    id: true,
    generation: true,
    activeFrom: true,
  }).extend({
    version: z.literal(SNAPSHOT_VERSION),
    position: z.object({
      bytes: z.number().int()
        .nonnegative(),
      n: z.number().int()
        .nonnegative(),
    }),
    identity: z.object({
      dev: z.number(),
      ino: z.number(),
    }),
    activeRun: scheduleRunSchema.optional(),
  }),
})

export interface SavedSchedule extends ScheduleState {
  id: string
  folder: string
  position: LogPosition
  issue?: string
}

interface CachedSchedule {
  signature: string
  saved: SavedSchedule
}

const known = new Map<string, CachedSchedule>()
const reported = new Map<string, string>()

function changedScheduleId({ change }: { change: ScheduleChange }): string {
  switch (change.t) {
    case 'schedule.saved': return change.schedule.id
    case 'schedule.run': return change.run.scheduleId
    case 'schedule.deleted': return change.scheduleId
  }
}

const logPath = ({ folder }: { folder: string }) => join(
  folder,
  'schedule.log',
)
const snapshotPath = ({ folder }: { folder: string }) => join(
  folder,
  'schedule.json',
)

// A pending run from before run folders holds its request nowhere else.
const snapshotRun = ({ run }: { run: ScheduleRun }) => run.status === 'pending' ? run : summarizeScheduleRun({ run })

export function saveScheduleSnapshot({
  saved,
  now,
}: {
  saved: SavedSchedule
  now: number
}): void {
  const { schedule } = saved

  if (!schedule) {
    return
  }

  const {
    id,
    generation,
    activeFrom,
    title,
    titanId,
    enabled,
    when,
    action,
  } = schedule
  const file = statSync(logPath(saved))
  const timing = enabled && !saved.deleted ? scheduleTiming({
    schedule,
    runs: saved.runs,
    now,
  }) : {}
  const contents = {
    title,
    titanId,
    enabled,
    deleted: saved.deleted,
    when,
    nextRun: timing.due?.at ?? timing.next?.at,
    action,
    runs: saved.runs.map(run => snapshotRun({ run })).reverse(),
    technical: {
      version: SNAPSHOT_VERSION,
      id,
      generation,
      activeFrom,
      position: saved.position,
      identity: {
        dev: file.dev,
        ino: file.ino,
      },
      activeRun: saved.activeRun && snapshotRun({ run: saved.activeRun }),
    },
  }
  replaceFile({
    path: snapshotPath(saved),
    text: `${JSON.stringify(
      contents,
      null,
      2,
    )}\n`,
  })
  known.delete(saved.folder)
}

function snapshot({
  folder,
  id,
}: {
  folder: string
  id: string
}): Pick<SavedSchedule, 'position' | 'schedule' | 'deleted' | 'runs' | 'activeRun'> {
  const fallback = {
    ...empty(),
    position: {
      bytes: 0,
      n: 0,
    },
  }

  try {
    const parsed = snapshotSchema.safeParse(JSON.parse(readFileSync(
      snapshotPath({ folder }),
      'utf8',
    )))

    if (!parsed.success || parsed.data.technical.id !== id) {
      return fallback
    }

    const file = statSync(logPath({ folder }))
    const {
      deleted,
      runs,
      technical,
      ...definition
    } = parsed.data
    const {
      position,
      identity,
      activeRun,
    } = technical
    const sameFile = identity.dev === file.dev && identity.ino === file.ino

    if (!sameFile || position.bytes > file.size) {
      return fallback
    }

    return {
      position,
      deleted,
      activeRun,
      runs: runs.reverse(),
      schedule: scheduleSchema.parse({
        ...definition,
        ...technical,
      }),
    }
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return fallback
    }

    throw error
  }
}

function scan({
  folder,
  id,
  state,
  after,
}: {
  folder: string
  id: string
  state: ScheduleState
  after: LogPosition
}): {
  state: ScheduleState
  position: LogPosition
} {
  const position = readLog({
    path: logPath({ folder }),
    after,
    rejectNewerVersions: true,
    accept: ({ entry }) => {
      const parsed = scheduleChange.safeParse(entry)

      if (!parsed.success || changedScheduleId({ change: parsed.data }) !== id) {
        throw new TitanError({
          code: 'SCHEDULE_LOG',
          message: `Unreadable schedule record ${entry.n}`,
        })
      }

      state = reduceSchedule({
        state,
        change: parsed.data,
      })
      state.runs = state.runs.slice(-RECENT_RUNS)
    },
  })

  return {
    state,
    position,
  }
}

export function readScheduleFolder({
  folder,
  id,
}: {
  folder: string
  id: string
}): SavedSchedule {
  const started = performance.now()
  const path = logPath({ folder })
  let signature = 'missing'

  try {
    const file = statSync(
      path,
      { throwIfNoEntry: false },
    )
    signature = file ? `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}` : signature
    const cached = known.get(folder)

    if (cached?.signature === signature) {
      return cached.saved
    }

    const initial = snapshot({
      folder,
      id,
    })
    const {
      state,
      position,
    } = scan({
      folder,
      id,
      state: initial,
      after: initial.position,
    })

    if (!state.schedule) {
      throw new TitanError({
        code: 'SCHEDULE_LOG',
        message: 'This schedule has no saved definition',
      })
    }

    const saved = {
      ...state,
      schedule: everyDayInstead({
        schedule: state.schedule,
        runs: state.runs,
      }),
      id,
      folder,
      position,
    }
    saveScheduleSnapshot({
      saved,
      now: Date.now(),
    })
    known.set(
      folder,
      {
        signature,
        saved,
      },
    )
    reported.delete(folder)

    return saved
  } catch (error) {
    const issue = error instanceof Error ? error.message : 'The schedule could not be read'

    if (reported.get(folder) !== signature) {
      log({
        level: 'error',
        operation: 'schedules.read',
        correlationId: id,
        ms: performance.now() - started,
        error,
      })
      reported.set(
        folder,
        signature,
      )
    }

    const saved = {
      ...empty(),
      id,
      folder,
      position: {
        bytes: 0,
        n: 0,
      },
      issue,
    }
    known.set(
      folder,
      {
        signature,
        saved,
      },
    )

    return saved
  }
}

export function readSchedules({ deleted = false }: { deleted?: boolean } = {}): SavedSchedule[] {
  const root = join(
    othrysHome(),
    'schedules',
  )

  if (!existsSync(root)) {
    return []
  }

  return readdirSync(
    root,
    { withFileTypes: true },
  ).flatMap(entry => {
    const id = SCHEDULE_FOLDER.exec(entry.name)?.[1]

    if (!entry.isDirectory() || !id) {
      return []
    }

    const saved = readScheduleFolder({
      folder: join(
        root,
        entry.name,
      ),
      id,
    })

    return saved.deleted && !deleted ? [] : [saved]
  })
}

export function scheduleRunPage({
  saved,
  before,
  limit = RECENT_RUNS,
}: {
  saved: SavedSchedule
  before?: string
  limit?: number
}) {
  const runs = new Map<string, ScheduleState['runs'][number]>()
  readLog({
    path: logPath(saved),
    readOnly: true,
    rejectNewerVersions: true,
    accept: ({ entry }) => {
      const change = scheduleChange.parse(entry)

      if (change.t === 'schedule.run') {
        runs.set(
          change.run.id,
          change.run,
        )
      }
    },
  })
  const ordered = [...runs.values()].reverse()
  const start = before ? ordered.findIndex(run => run.id === before) + 1 : 0

  if (before && !start) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: 'Schedule run cursor was not found',
    })
  }

  const page = ordered.slice(
    start,
    start + limit,
  )

  return {
    runs: page.map(run => summarizeScheduleRun({ run })),
    before: ordered.length > start + limit ? page.at(-1)?.id : undefined,
  }
}
