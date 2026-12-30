import { defineCommand } from '#cli/define-command.ts'
import { listLeftovers } from '#tasks/leftovers-list.ts'

export const cleanCommand = defineCommand({
  name: 'clean',
  summary: 'Lists what closed tasks left on disk, what will be saved, and why folders stay. It deletes nothing.',
  example: 'othrys clean',
  flags: {
    task: {
      type: 'string',
      description: 'Only this closed task.',
    },
  },
  run: ({
    input,
    titanId,
  }) => listLeftovers({
    titanId,
    task: input.task,
  }),
})
