import { z } from 'zod'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { loadTitan } from '#store/store.ts'
import { ownerPolis } from '#memory/owner-polis.ts'
import { localWake, nextWake } from '#hypnos/wake.ts'
import { workerIdentity } from '#workers/worker-identity.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'

export const hypnosCommand = defineCommand({
  name: 'hypnos',
  summary: 'Record decisions/results, read catch-up, night rules, wake time, current idle-sleep protection, notification hold and observation gaps; start or end Hypnos. Wake moments include a timezone.',
  example: 'othrys hypnos --start --wake-at 2030-12-28T07:30:00-03:00 --note "Finish the guide first"',
  flags: {
    night: {
      type: 'string',
      description: 'The saved night ID for a report or catch-up; otherwise use the task workspace’s active or latest night.',
    },
    task: {
      type: 'string',
      description: 'Any existing task ID or local key. Defaults to this worker’s task, or Titan.',
    },
    decision: {
      type: 'string',
      description: 'What was decided. Missing details are saved with named gaps.',
    },
    why: {
      type: 'string',
      description: 'Why this decision was made.',
    },
    effect: {
      type: 'string',
      description: 'What the decision changes for the owner.',
    },
    alternatives: {
      type: 'string',
      description: 'Other options and each trade-off, when available.',
    },
    result: {
      type: 'string',
      description: 'What is done or its current state.',
    },
    state: {
      type: 'choice',
      values: [
        'done',
        'open',
      ],
      description: 'The result state; omitted state is saved as a gap and counted as open unless the native task is done.',
    },
    proof: {
      type: 'string',
      description: 'A link or other evidence for the result.',
    },
    opened: {
      type: 'boolean',
      description: 'With --catch-up, durably mark that saved night opened across devices.',
    },
    'catch-up': {
      type: 'boolean',
      description: 'Read decisions, results, owner waits, running tasks and work without wrap-ups from saved history.',
    },
    start: {
      type: 'boolean',
      description: 'Start immediately with the saved night rules, unless this workspace already has an active night.',
    },
    end: {
      type: 'boolean',
      description: 'Wake this workspace. Running workers keep going.',
    },
    'expected-night': {
      type: 'string',
      description: 'Refuse a new action if the latest night differs from this ID; none means no saved night.',
    },
    'wake-time': {
      type: 'string',
      description: 'Wake at the next HH:mm shown by the computer clock, today or tomorrow.',
    },
    'wake-local': {
      type: 'string',
      description: 'Wake date/time YYYY-MM-DDTHH:mm in this computer’s timezone.',
    },
    'wake-zone': {
      type: 'string',
      description: 'With --wake-time or --wake-local, refuse if the computer timezone changed since it was read.',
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
    if (input.opened && !input['catch-up']) {
      throw new UsageError({
        message: 'Choose a catch-up to mark opened',
        fix: 'use --catch-up --night <id> --opened',
      })
    }

    if (input.rules !== undefined && input['event-id'] !== undefined) {
      throw new UsageError({
        message: 'Night rules are a plain file edit',
        fix: 'omit --event-id for --rules; use action IDs for --start, --end, --note or --apply-rules',
      })
    }

    const clock = input['wake-time'] !== undefined
    const local = input['wake-local'] !== undefined || clock

    const conflictingWake = local && input['wake-at'] !== undefined || clock && input['wake-local'] !== undefined
    const zoneWithoutLocal = input['wake-zone'] !== undefined && !local

    if (conflictingWake || zoneWithoutLocal) {
      throw new UsageError({
        message: 'Choose one wake representation',
        fix: 'use --wake-at with an explicit offset, or --wake-local with the computer timezone',
      })
    }

    const report = input.decision !== undefined || input.result !== undefined
    const actions = [
      report,
      input['catch-up'],
      input.start,
      input.end,
      input.rules !== undefined,
      input['apply-rules'],
      (input['wake-at'] !== undefined || local) && !input.start,
    ].filter(Boolean)

    const changesNothingTonight = Boolean(input.end || input.rules !== undefined || (input['wake-at'] !== undefined || local) && !input.start)
    const noteWithoutNightAction = changesNothingTonight && input.note !== undefined

    if (actions.length > 1 || noteWithoutNightAction) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'use --start with --wake-at, --wake-at alone, --end, or --apply-rules',
      })
    }

    if (input.decision !== undefined && input.result !== undefined) {
      throw new UsageError({
        message: 'Choose a decision or a result',
        fix: 'save each report with its own stable event ID',
      })
    }

    const reportDetails = [
      input.why,
      input.effect,
      input.alternatives,
      input.state,
      input.proof,
    ].some(value => value !== undefined)
    const reportSelection = input.night !== undefined || input.task !== undefined

    if ((reportDetails || reportSelection) && !report && !input['catch-up']) {
      throw new UsageError({
        message: 'Report fields need a report or catch-up action',
        fix: 'use --decision, --result or --catch-up',
      })
    }

    const readOnlyId = input['event-id'] !== undefined && !input.opened
    const catchUpWithExtras = Boolean(input['catch-up']) && (reportDetails || readOnlyId || input.note !== undefined)
    const reportWithNote = report && input.note !== undefined

    if (catchUpWithExtras || reportWithNote) {
      throw new UsageError({
        message: 'Choose one Hypnos action',
        fix: 'save a report separately from instructions or a catch-up read',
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
  }) => {
    const action = meta({ values: input })
    const task = input.task ?? workerIdentity({ actor: action.actor })?.task
    const selection = {
      titanId,
      task,
      nightId: input.night,
    }

    if (input['catch-up']) {
      return hypnos().catchUp({
        ...selection,
        opened: input.opened,
        meta: action,
      })
    }

    if (input.decision !== undefined || input.result !== undefined) {
      return hypnos().report({
        ...selection,
        meta: action,
        content: {
          kind: input.decision !== undefined ? 'decision' : 'result',
          summary: input.decision ?? input.result ?? '',
          why: input.why,
          effect: input.effect,
          alternatives: input.alternatives,
          state: input.state,
          proof: input.proof,
        },
      })
    }

    return hypnos().change({
      titanId,
      polis: ownerPolis({ state: loadTitan({ titanId }).state }),
      meta: action,
      start: input.start,
      end: input.end,
      wakeAt: clockWake({ input }),
      rules: input.rules,
      applyRules: input['apply-rules'],
      expectedNight: input['expected-night'],
      note: input.note,
    })
  },
})

function clockWake({ input }: {
  input: {
    'wake-time'?: string
    'wake-zone'?: string
    'wake-local'?: string
    'wake-at'?: string
  }
}) {
  if (input['wake-time'] !== undefined) {
    return nextWake({
      time: input['wake-time'],
      timeZone: input['wake-zone'],
    })
  }

  return input['wake-local'] !== undefined ? localWake({
    value: input['wake-local'],
    timeZone: input['wake-zone'],
  }) : input['wake-at']
}
