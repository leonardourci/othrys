import { defineCommand } from '#cli/define-command.ts'
import { TitanError } from '#store/errors.ts'
import { readSchedules } from '#schedules/read.ts'
import { SCHEDULE_NAME } from '#schedules/names.ts'

export const scheduleCommand = defineCommand({
  name: SCHEDULE_NAME,
  summary: 'Reads saved schedules and their runs for this Titan.',
  example: 'othrys schedule',
  flags: {
    id: {
      type: 'string',
      description: 'Read one schedule and its run records.',
    },
  },
  run: ({
    input,
    titanId,
  }) => {
    const schedules = readSchedules().filter(item => item.schedule.titanId === titanId)

    if (input.id === undefined) {
      return { schedules }
    }

    const found = schedules.find(item => item.schedule.id === input.id)

    if (!found) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: `Schedule ${input.id} was not found in this Titan`,
      })
    }

    return {
      schedule: found.schedule,
      runs: found.runs,
    }
  },
})
