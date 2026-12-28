import { z } from 'zod'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { loadTitan } from '#store/store.ts'
import { ownerPolis } from '#memory/owner-polis.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'

export const hypnosCommand = defineCommand({
  name: 'hypnos',
  summary: 'Read night rules, wake time, current idle-sleep protection, notification hold and observation gaps; start or end Hypnos. Wake moments include a timezone.',
  example: 'othrys hypnos --start --wake-at 2030-12-28T07:30:00-03:00 --note "Finish the guide first"',
  flags: {
    start: {
      type: 'boolean',
      description: 'Start immediately with the saved night rules, unless this workspace already has an active night.',
    },
    end: {
      type: 'boolean',
      description: 'Wake this workspace. Running workers keep going.',
    },
    'wake-at': {
      type: 'string',
      description: 'A future ISO date/time with timezone; alone, changes the active night and its instruction version.',
    },
    rules: {
      type: 'string',
      description: 'Replace the workspace’s plain Markdown night-rules file. An active night keeps its snapshot until --apply-rules.',
    },
    'apply-rules': {
      type: 'boolean',
      description: 'Apply the current Markdown rules to this active night as a new instruction version.',
    },
    note: {
      type: 'string',
      description: 'Instructions for this night only, above its saved rules.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable night action ID, reused on retries; not used for plain Markdown rule edits.',
    },
  },
  check: ({ input }) => {
    if (input.rules !== undefined && input['event-id'] !== undefined) {
      throw new UsageError({
        message: 'Night rules are a plain file edit',
        fix: 'omit --event-id for --rules; use action IDs for --start, --end, --note or --apply-rules',
      })
    }

    const actions = [
      input.start,
      input.end,
      input.rules !== undefined,
      input['apply-rules'],
      input['wake-at'] !== undefined && !input.start,
    ].filter(Boolean)

    const changesNothingTonight = Boolean(input.end || input.rules !== undefined || input['wake-at'] !== undefined && !input.start)
    const noteWithoutNightAction = changesNothingTonight && input.note !== undefined

    if (actions.length > 1 || noteWithoutNightAction) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'use --start with --wake-at, --wake-at alone, --end, or --apply-rules',
      })
    }

    if (input['wake-at'] && !z.iso.datetime({ offset: true }).safeParse(input['wake-at']).success) {
      throw new UsageError({
        message: 'The wake moment needs an explicit timezone',
        fix: 'use an ISO date/time ending in Z or an offset such as -03:00',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => hypnos().change({
    titanId,
    polis: ownerPolis({ state: loadTitan({ titanId }).state }),
    meta: meta({ values: input }),
    start: input.start,
    end: input.end,
    wakeAt: input['wake-at'],
    rules: input.rules,
    applyRules: input['apply-rules'],
    note: input.note,
  }),
})
