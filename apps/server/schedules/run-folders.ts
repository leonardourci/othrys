import { join } from 'node:path'
import { z } from 'zod'
import { appendLog, readLog, type LogFact, type LogPosition } from '#store/log.ts'
import { taskFolderName } from '#store/task-index.ts'
import { TitanError } from '#store/errors.ts'
import { scheduleRunSchema, summarizeScheduleRun, type Schedule, type ScheduleRun } from './model.ts'

const START: LogPosition = {
  bytes: 0,
  n: 0,
}
const runEntry = z.object({
  t: z.literal('run'),
  run: scheduleRunSchema,
})

interface RunPlace {
  folder: string
  run: Pick<ScheduleRun, 'id' | 'dueAt'>
}

const runLogPath = ({
  folder,
  run,
}: RunPlace) => join(
  folder,
  'runs',
  taskFolderName({
    task: `task-${run.id}`,
    at: run.dueAt,
  }),
  'run.log',
)

function readRunLog({ ...place }: RunPlace) {
  let request: Schedule | undefined
  const position = readLog({
    path: runLogPath(place),
    after: START,
    rejectNewerVersions: true,
    accept: ({ entry }) => {
      const parsed = runEntry.safeParse(entry)

      if (!parsed.success) {
        throw new TitanError({
          code: 'SCHEDULE_LOG',
          message: `Unreadable run record ${entry.n}`,
        })
      }

      request ??= parsed.data.run.request
    },
  })

  return {
    position,
    request,
  }
}

export function appendRun({
  folder,
  run,
  fact,
}: {
  folder: string
  run: ScheduleRun
  fact: Pick<LogFact, 'at' | 'by' | 'id'>
}): void {
  const place = {
    folder,
    run,
  }
  const {
    position,
    request,
  } = readRunLog(place)
  appendLog({
    path: runLogPath(place),
    after: position,
    entries: [
      {
        ...fact,
        t: 'run',
        run: request ? summarizeScheduleRun({ run }) : run,
      },
    ],
  })
}

// Histories from before run folders hold the request in the run itself.
export function runRequest({
  folder,
  run,
}: {
  folder: string
  run: ScheduleRun
}): Schedule | undefined {
  return run.request ?? readRunLog({
    folder,
    run,
  }).request
}
