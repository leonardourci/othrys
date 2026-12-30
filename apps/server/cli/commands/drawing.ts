import { resolve } from 'node:path'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#cli/cli-support.ts'
import { requestCwd, requestEnv } from '#cli/request-context.ts'
import { SCHEMES, WIDTHS } from '#drawings/model.ts'
import { showDrawing } from '#drawings/show.ts'
import { workerIdentity } from '#workers/worker-identity.ts'

export const drawingCommand = defineCommand({
  name: 'drawing',
  summary: 'Shows an HTML page on a task as a drawing. The same page shown again becomes its next version; older versions stay until the card is finished.',
  example: 'othrys drawing --page limits.html',
  flags: {
    page: {
      type: 'string',
      required: true,
      placeholder: '<file.html>',
      description: 'The page. The pictures, fonts and scripts its markup loads are packed into it, so keep them beside it.',
    },
    description: {
      type: 'string',
      description: 'A short description of what the drawing shows, for finding it again without opening it.',
    },
    'after-notes': {
      type: 'string',
      placeholder: '<UUID>,<UUID>',
      description: 'Notes this version follows. Unknown or other-drawing IDs are omitted and named in the receipt.',
    },
    'only-on': {
      type: 'choice',
      values: WIDTHS,
      description: 'The page was made for this one only, so the other button of its Computer / Phone switch is off and says why.',
    },
    'only-in': {
      type: 'choice',
      values: SCHEMES,
      description: 'The page was made for this one only, so the other button of its Light / Dark switch is off and says why.',
    },
    task: {
      type: 'string',
      description: 'The task it belongs to; a worker’s own task when left out.',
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
  run: async ({
    input,
    titanId,
  }) => {
    const task = input.task ?? workerIdentity({ actor: input.actor })?.task

    if (!task) {
      throw new UsageError({
        message: 'no task to show the drawing on',
        fix: 'add --task with the ID of the task',
      })
    }

    return await showDrawing({
      titanId,
      task,
      page: resolve(
        requestCwd(),
        input.page,
      ),
      description: input.description,
      afterNotes: input['after-notes'],
      onlyOn: input['only-on'],
      onlyIn: input['only-in'],
      meta: meta({
        values: {
          ...input,
          actor: input.actor ?? requestEnv().OTHRYS_ACTOR,
        },
      }),
    })
  },
  hints: () => [
    'Othrys gives every drawing its Play / Comment, Computer / Phone and Light / Dark switches and a button that starts it over: draw only the content, and every drawing works in light and dark and on a computer and a phone',
    'A page made for only one of them says so with --only-on or --only-in, and Othrys turns the other button off and tells the owner why',
    'showsNothing says that the page opens empty',
    'Look at the drawing at its address, which opens only on this computer; the owner opens it on the task in Othrys',
    'A page there has no network, so what it cannot load is named under missing',
    'Put a missing file beside the page and load it in the markup, or write it into the page as a data: address, then show the page again',
  ],
})
