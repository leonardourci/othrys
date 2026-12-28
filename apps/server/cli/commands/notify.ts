import { defineCommand, UsageError } from '#cli/define-command.ts'
import { notify } from '#notifications/notifications.service.ts'
import { workerIdentity } from '#workers/worker-identity.ts'

export const notifyCommand = defineCommand({
  name: 'notify',
  summary: 'Saves an explicit notification for your enabled devices. A queued receipt means saved, not displayed; needs-you never sends one by itself.',
  example: 'othrys notify --id <uuid> --title "Ready to try" --body "Open the trial on this task" --task <task>',
  flags: {
    id: {
      type: 'string',
      required: true,
      description: 'A stable UUID; reuse it with identical content when retrying.',
    },
    title: {
      type: 'string',
      required: true,
      description: 'The notification title, up to 120 characters.',
    },
    body: {
      type: 'string',
      required: true,
      description: 'The text shown on the device, up to 1000 characters.',
    },
    task: {
      type: 'string',
      description: 'The task to open; your assigned task when omitted.',
    },
    schedule: {
      type: 'string',
      description: 'The schedule to open instead of a task.',
    },
    actor: {
      type: 'string',
      description: 'The caller identity.',
    },
  },
  check: ({ input }) => {
    if (input.task && input.schedule) {
      throw new UsageError({
        message: 'a notification opens one task or one schedule',
        fix: 'use either --task or --schedule',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    if (input.schedule) {
      return notify({
        titanId,
        id: input.id,
        title: input.title,
        body: input.body,
        source: 'agent',
        target: {
          kind: 'schedule',
          id: input.schedule,
        },
      })
    }

    const task = input.task ?? workerIdentity({ actor: input.actor })?.task

    if (!task) {
      throw new UsageError({
        message: 'no notification target',
        fix: 'add --task or --schedule',
      })
    }

    return notify({
      titanId,
      id: input.id,
      title: input.title,
      body: input.body,
      source: 'agent',
      target: {
        kind: 'task',
        id: task,
      },
    })
  },
})
