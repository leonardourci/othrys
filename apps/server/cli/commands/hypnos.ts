import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'

export const hypnosCommand = defineCommand({
  name: 'hypnos',
  summary: 'Read Hypnos or turn away mode on/off for all Titans, with no timer. Preferences are one line each in the Titan’s rules.md.',
  example: 'othrys hypnos --start --event-id <stable-id>',
  flags: {
    clock: {
      type: 'boolean',
      description: 'Read the computer clock and time zone without changing Hypnos.',
    },
    'expected-period': {
      type: 'string',
      description: 'Refuse a delayed first switch against another period; none expects no period. Concurrent starts coalesce.',
    },
    start: {
      type: 'boolean',
      description: 'Turn Hypnos on for all Titans immediately. An active period keeps its ID and start time. For a chat request, confirm the owner’s intent once first unless already explicit.',
    },
    end: {
      type: 'boolean',
      description: 'Turn Hypnos off for all Titans. Ongoing tasks keep running.',
    },
    rules: {
      type: 'string',
      description: 'Replace this Titan’s preferences in rules.md, one line per preference. Fixed rules always apply while on.',
    },
    'expected-rules': {
      type: 'string',
      description: 'Only replace preferences if rules.md still contains this text. Repeating the same saved text is safe.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable switch action ID, reused on retries.',
    },
  },
  check: ({ input }) => {
    if ([
      input.clock,
      input.start,
      input.end,
      input.rules !== undefined,
    ].filter(Boolean).length > 1) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'use --clock, --start, --end or --rules separately',
      })
    }

    if (input['expected-period'] !== undefined && !input.start && !input.end) {
      throw new UsageError({
        message: '--expected-period needs a switch action',
        fix: 'use it with --start or --end',
      })
    }

    if (input['expected-rules'] !== undefined && input.rules === undefined) {
      throw new UsageError({
        message: '--expected-rules needs a preference edit',
        fix: 'use it with --rules',
      })
    }

    if ((input.rules !== undefined || input.clock) && input['event-id'] !== undefined) {
      throw new UsageError({
        message: 'Reads and plain file edits take no event ID',
        fix: 'omit --event-id with --clock or --rules',
      })
    }
  },
  run: ({
    input,
    titanId,
  }) => input.clock ? { ...hypnos().clock() } : hypnos().change({
    titanId,
    meta: meta({ values: input }),
    enabled: requestedMode({
      start: input.start,
      end: input.end,
    }),
    rules: input.rules,
    expectedRules: input['expected-rules'],
    expectedPeriod: input['expected-period'],
  }),
})

function requestedMode({
  start,
  end,
}: {
  start?: boolean
  end?: boolean
}): boolean | undefined {
  if (start) {
    return true
  }

  return end ? false : undefined
}
