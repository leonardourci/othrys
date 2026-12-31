import { meta } from '#cli/cli-support.ts'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { agentRequest } from '#cli/request-context.ts'
import { actOnTask, computerStatus, setUpComputer, usesNow } from '#computer/control.ts'
import { switchComputerUse } from '#computer/settings.ts'
import { TASK_ACTIONS } from '#computer/task-actions.ts'
import { loadTitan } from '#store/store.ts'
import { findCard } from '#tasks/push-rules.ts'

export const computerCommand = defineCommand({
  name: 'computer',
  summary: 'Shows whether agents can use this computer’s windows, and which task controls which app.',
  example: 'othrys computer --task <task> --do stop',
  flags: {
    on: {
      type: 'boolean',
      description: 'Let this Titan’s tasks control windows on this Mac, and set up what is still missing: the driver at the version this Othrys knows, then its window that leads through two switches in System Settings.',
    },
    off: {
      type: 'boolean',
      description: 'Take the computer away from this Titan’s tasks at once.',
    },
    task: {
      type: 'string',
      placeholder: '<task>',
      description: 'The task that --do is about.',
    },
    do: {
      type: 'choice',
      values: TASK_ACTIONS,
      description: 'stop takes the computer out of its hands at once and go-on lets it use it again; take-over gives its window to the owner, show brings that window up on this Mac and give-back returns it; take-yes-back ends a yes to more than one press. Only the owner does more than stop.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable ID for retrying this action.',
    },
  },
  check: ({ input }) => {
    if (input.on && input.off) {
      throw new UsageError({
        message: '--on and --off together',
        fix: 'use one of them',
      })
    }

    if ((input.task === undefined) !== (input.do === undefined)) {
      throw new UsageError({
        message: '--task and --do go together',
        fix: 'name the task and what to do',
        example: 'othrys computer --task <task> --do stop',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    if (input.on) {
      // KEEP: The driver's window comes up on the owner's screen, so only the owner opens it.
      setUpComputer({ mayAsk: !agentRequest() })
    }

    if (input.on || input.off) {
      switchComputerUse({
        titanId,
        on: input.on === true,
        meta: meta({ values: input }),
      })
    }

    if (input.task !== undefined && input.do !== undefined) {
      const { id } = findCard({
        state: loadTitan({ titanId }).state,
        ref: input.task,
      })
      await actOnTask({
        action: input.do,
        titanId,
        task: id,
        meta: meta({ values: input }),
      })

      return { uses: usesNow() }
    }

    return await computerStatus()
  },
})
