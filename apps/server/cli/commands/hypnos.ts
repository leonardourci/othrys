import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'

export const hypnosCommand = defineCommand({
  name: 'hypnos',
  summary: 'Read Hypnos or turn away mode on/off for all Titans, with no timer. Preferences are one line each in the Titan’s rules.md.',
  example: 'othrys hypnos --start --event-id <stable-id>',
  flags: {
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
      description: 'Replace this Titan’s preferences in rules.md, one line per chip. Fixed rules always apply while on.',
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
      input.start,
      input.end,
      input.rules !== undefined,
    ].filter(Boolean).length > 1) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'use --start, --end or --rules separately',
      })
    }

    if (input.rules !== undefined && input['event-id'] !== undefined) {
      throw new UsageError({
        message: 'Preferences are a plain file edit',
        fix: 'omit --event-id when editing --rules',
      })
    }
  },
  run: ({
    input,
    titanId,
  }) => hypnos().change({
    titanId,
    meta: meta({ values: input }),
    enabled: input.start ? true : input.end ? false : undefined,
    rules: input.rules,
  }),
})
