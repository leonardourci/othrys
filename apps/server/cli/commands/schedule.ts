import { z } from 'zod'
import { scheduleCalendar } from '#schedules/calendar.ts'
import { previewSchedule } from '#schedules/preview.ts'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { requestEnv } from '#cli/request-context.ts'
import { TitanError } from '#store/errors.ts'
import { deleteSchedule, saveSchedule, scheduleById } from '#schedules/files.ts'
import { deletedSchedules, scheduleList, schedulePage, scheduleView, scheduleVisible } from '#schedules/schedules.service.ts'
import { readSchedules, scheduleRunPage } from '#schedules/read.ts'
import { tellScheduleChange } from '#schedules/notices.ts'
import { SCHEDULE_NAME } from '#schedules/names.ts'

const MOST_DAYS = 42

export const scheduleCommand = defineCommand({
  name: SCHEDULE_NAME,
  summary: 'Lists schedules by title, time, next run and ID; --id <uuid> shows one with its instructions and its latest 50 runs, and --before pages older ones. Saves a definition, switches it on or off, moves and deletes it. Intervals use whole hours from 1 to 24.',
  example: 'othrys schedule --id <uuid> --enabled off',
  flags: {
    preview: {
      type: 'string',
      description: 'Preview a local date and time in the computer timezone: JSON kind, date, time, hours or days. Saves nothing.',
    },
    id: {
      type: 'string',
      description: 'The stable schedule UUID; reuse it when retrying a save.',
    },
    save: {
      type: 'string',
      description: 'A JSON definition with title, enabled, when and action; titanId moves it to that Titan. Supply --id. A full save of a one-time entry needs a future moment; creation, retiming and switching on exclude earlier occurrences.',
    },
    enabled: {
      type: 'choice',
      values: [
        'on',
        'off',
      ],
      description: 'Switch this schedule on or off.',
    },
    delete: {
      type: 'boolean',
      description: 'Delete this schedule, preserving its journal.',
    },
    deleted: {
      type: 'boolean',
      description: 'List the deleted schedules, whose files stay.',
    },
    from: {
      type: 'string',
      description: 'Show what ran and what is expected from this local date, YYYY-MM-DD; see --days.',
    },
    days: {
      type: 'string',
      description: 'How many days --from covers, 1 to 42. One without it.',
    },
    full: {
      type: 'boolean',
      description: 'With the list or a change, answer with every definition, its newest run and the five newest runs, as the page reads them.',
    },
    'move-to': {
      type: 'string',
      description: 'Move this schedule to another Titan without moving its files.',
    },
    before: {
      type: 'string',
      description: 'An older run page, before this run UUID.',
    },
    actor: {
      type: 'string',
      description: 'The identity of the caller.',
    },
  },
  check: ({ input }) => {
    const actions = [
      input.save !== undefined,
      input.enabled !== undefined,
      input.delete === true,
      input['move-to'] !== undefined,
      input.before !== undefined,
    ].filter(Boolean)

    if (input.preview !== undefined && (actions.length || input.id)) {
      throw new UsageError({
        message: 'preview saves nothing',
        fix: 'use --preview without an ID or another action',
      })
    }

    const dated = input.from !== undefined
    const wrongDate = dated && !z.iso.date().safeParse(input.from).success
    const days = Number(input.days ?? 1)
    const wrongDays = input.days !== undefined && !dated
      || !Number.isInteger(days) || days < 1 || days > MOST_DAYS

    if (wrongDate || wrongDays) {
      throw new UsageError({
        message: 'unknown span of days',
        fix: `use --from YYYY-MM-DD with --days 1 to ${MOST_DAYS}`,
      })
    }

    if (actions.length > 1 || actions.length && !input.id) {
      throw new UsageError({
        message: 'choose one schedule action and its ID',
        fix: 'use --id <uuid> with one of --save, --enabled, --delete, --move-to or --before',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    const now = Date.now()
    const actor = input.actor ?? requestEnv().OTHRYS_ACTOR ?? 'cli'

    if (input.preview !== undefined) {
      let definition: unknown

      try {
        definition = JSON.parse(input.preview)
      } catch {
        throw new UsageError({
          message: 'invalid preview JSON',
          fix: 'supply kind, date and time as JSON',
        })
      }

      return previewSchedule({
        input: definition,
        now,
      })
    }

    if (input.from !== undefined) {
      return {
        calendar: scheduleCalendar({
          titanId,
          from: input.from,
          days: Number(input.days ?? 1),
          now,
        }),
      }
    }

    if (input.deleted) {
      return {
        deleted: deletedSchedules({
          titanId,
          now,
        }),
      }
    }

    const page = () => input.full ? schedulePage({
      titanId,
      now,
    }) : {}

    if (input.id === undefined) {
      return input.full ? page() : scheduleList({
        titanId,
        now,
      })
    }

    const prior = readSchedules({ deleted: true }).find(saved => saved.id === input.id)

    if (prior && !scheduleVisible({
      saved: prior,
      titanId,
    })) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: 'Schedule was not found in this Titan',
      })
    }

    const before = prior?.deleted ? undefined : prior?.schedule

    if (input.delete) {
      deleteSchedule({
        id: input.id,
        actor,
        now,
      })
      await tellScheduleChange({
        before,
        actor,
        now,
      })

      return {
        id: input.id,
        deleted: true,
        ...page(),
      }
    }

    if (input.save !== undefined) {
      let definition: unknown

      try {
        definition = JSON.parse(input.save)
      } catch {
        throw new UsageError({
          message: 'invalid schedule JSON',
          fix: 'supply a JSON object to --save',
        })
      }

      if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
        throw new TitanError({
          code: 'VALIDATION_ERROR',
          message: 'The schedule must be a JSON object',
        })
      }

      saveSchedule({
        input: {
          titanId: prior?.schedule?.titanId ?? titanId,
          ...definition,
          id: input.id,
        },
        actor,
        now,
      })
    }

    let saved = scheduleById({ id: input.id })

    if (input.enabled !== undefined || input['move-to'] !== undefined) {
      saveSchedule({
        input: {
          ...saved.schedule,
          enabled: input.enabled === undefined ? saved.schedule?.enabled : input.enabled === 'on',
          titanId: input['move-to'] ?? saved.schedule?.titanId,
        },
        actor,
        now,
        preserveTime: true,
      })
      saved = scheduleById({ id: input.id })
    }

    if (input.before) {
      if (saved.issue) {
        throw new TitanError({
          code: 'SCHEDULE_LOG',
          message: saved.issue,
        })
      }

      return scheduleRunPage({
        saved,
        before: input.before,
      })
    }

    const wrote = input.save !== undefined || input.enabled !== undefined || input['move-to'] !== undefined

    if (wrote) {
      await tellScheduleChange({
        before,
        after: saved.schedule,
        actor,
        now,
      })
    }

    if (!wrote && !saved.issue) {
      return {
        ...scheduleView({
          saved,
          now,
        }),
        ...scheduleRunPage({ saved }),
      }
    }

    return {
      ...scheduleView({
        saved,
        now,
      }),
      ...page(),
    }
  },
})
