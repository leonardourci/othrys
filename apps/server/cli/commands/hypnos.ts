import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { workerIdentity } from '#workers/worker-identity.ts'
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
    decision: {
      type: 'string',
      description: 'Report a decision. Omitted details are saved as gaps.',
    },
    why: {
      type: 'string',
      description: 'Why the decision was made.',
    },
    effect: {
      type: 'string',
      description: 'What changes for the owner.',
    },
    basis: {
      type: 'string',
      description: 'The owner instruction and its reference, or the agent’s own choice.',
    },
    alternatives: {
      type: 'string',
      description: 'Other options and their trade-offs.',
    },
    result: {
      type: 'string',
      description: 'Report a result, including a partial result.',
    },
    state: {
      type: 'choice',
      values: [
        'done',
        'open',
      ],
      description: 'Whether the result is complete or still open.',
    },
    proof: {
      type: 'string',
      description: 'Evidence for this result.',
    },
    task: {
      type: 'string',
      description: 'Task ID or local key. Defaults to the worker’s task, otherwise the Titan.',
    },
    period: {
      type: 'string',
      description: 'Global period ID. Defaults to the active or most recent period.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable switch or report ID, reused on retries.',
    },
  },
  check: ({ input }) => {
    const decision = input.decision !== undefined
    const result = input.result !== undefined

    if ([
      decision,
      result,
      input.clock,
      input.start,
      input.end,
      input.rules !== undefined,
    ].filter(Boolean).length > 1) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'use one action at a time',
      })
    }

    if (!decision && [
      input.why,
      input.effect,
      input.basis,
      input.alternatives,
    ].some(value => value !== undefined)) {
      throw new UsageError({
        message: 'Decision details need --decision',
        fix: 'supply the decision or omit its details',
      })
    }

    if (!result && (input.proof !== undefined || input.state !== undefined)) {
      throw new UsageError({
        message: 'Result details need --result',
        fix: 'supply the result or omit its details',
      })
    }

    if (!decision && !result && (input.task !== undefined || input.period !== undefined)) {
      throw new UsageError({
        message: 'A report target needs a report',
        fix: 'add --decision or --result',
      })
    }

    if (input['event-id'] !== undefined && !input['event-id'].trim()) {
      throw new UsageError({
        message: 'An event ID cannot be empty',
        fix: 'use a stable, nonempty ID',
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
  }) => {
    const service = hypnos()

    if (input.clock) {
      return { ...service.clock() }
    }

    const author = meta({ values: input })

    if (input.decision !== undefined || input.result !== undefined) {
      return service.report({
        titanId,
        meta: author,
        periodId: input.period,
        task: input.task ?? workerIdentity({ actor: author.actor })?.task,
        report: input.decision !== undefined ? {
          kind: 'decision',
          summary: input.decision,
          why: input.why,
          effect: input.effect,
          basis: input.basis,
          alternatives: input.alternatives,
        } : {
          kind: 'result',
          summary: input.result!,
          state: input.state,
          proof: input.proof,
        },
      })
    }

    return service.change({
      titanId,
      meta: author,
      enabled: requestedMode({
        start: input.start,
        end: input.end,
      }),
      rules: input.rules,
      expectedRules: input['expected-rules'],
      expectedPeriod: input['expected-period'],
    })
  },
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
