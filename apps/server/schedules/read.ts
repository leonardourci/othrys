import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readLog, type LogPosition } from '#store/log.ts'
import { othrysHome } from '#store/paths.ts'
import { TitanError } from '#store/errors.ts'
import { reduceSchedule, scheduleChange, type ScheduleChange, type ScheduleState } from './model.ts'

const SCHEDULE_FOLDER = /^\d{4}-\d{2}-\d{2}-\d{4}--([0-9a-f-]{36})$/

interface SavedSchedule extends ScheduleState {
  folder: string
  position: LogPosition
}

function changedScheduleId({ change }: { change: ScheduleChange }): string {
  switch (change.t) {
    case 'schedule.saved':
      return change.schedule.id
    case 'schedule.run':
      return change.run.scheduleId
    case 'schedule.deleted':
      return change.scheduleId
  }
}

export function readSchedules(): SavedSchedule[] {
  const root = join(
    othrysHome(),
    'schedules',
  )

  if (!existsSync(root)) {
    return []
  }

  const schedules: SavedSchedule[] = []

  for (const entry of readdirSync(
    root,
    { withFileTypes: true },
  )) {
    const id = SCHEDULE_FOLDER.exec(entry.name)?.[1]

    if (!entry.isDirectory() || !id) {
      continue
    }

    const folder = join(
      root,
      entry.name,
    )
    let state: ScheduleState = {
      deleted: false,
      runs: [],
    }
    const position = readLog({
      path: join(
        folder,
        'schedule.log',
      ),
      readOnly: true,
      accept: ({ entry: fact }) => {
        const parsed = scheduleChange.safeParse(fact)

        if (!parsed.success) {
          throw new TitanError({
            code: 'SCHEDULE_LOG',
            message: `Invalid schedule record ${fact.n} in ${folder}`,
          })
        }

        const change = parsed.data
        const savedId = changedScheduleId({ change })

        if (savedId !== id) {
          throw new TitanError({
            code: 'SCHEDULE_LOG',
            message: `Schedule record ${fact.n} belongs to another folder in ${folder}`,
          })
        }

        state = reduceSchedule({
          state,
          change,
        })
      },
    })

    if (state.schedule && !state.deleted) {
      schedules.push({
        ...state,
        folder,
        position,
      })
    }
  }

  return schedules
}
