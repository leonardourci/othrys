import { checkPause } from '#pauses/check.ts'
import { recordExitCode, requestEnv } from '#core/request-context.ts'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { meta } from '#core/cli-support.ts'
import { requestPause } from '#pauses/request.ts'
import type { PauseScope } from '#pauses/model.ts'

function pauseCommand({ resume }: { resume: boolean }) {
  return defineCommand({
    name: resume ? 'resume' : 'pause',
    summary: resume ? 'Resumes this scope; independent pauses remain. An account without quota waits for its reset, or tries once when no reset is known.' : 'Stops this scope and keeps it paused across restarts.',
    example: `othrys ${resume ? 'resume' : 'pause'} --titan default`,
    flags: {
      check: {
        type: 'boolean',
        description: 'Read saved state without changing anything: exit 0 when allowed, 3 when paused. Works while Othrys is stopped; missing files mean not paused.',
      },
      task: {
        type: 'string',
        description: 'One card to pause or resume.',
      },
      project: {
        type: 'string',
        description: 'A project column, for every Titan that uses it.',
      },
      ask: {
        type: 'string',
        description: 'The owner’s exact words; required for agents.',
      },
      message: {
        type: 'string',
        description: 'The ID of that owner message; required for agents.',
      },
      reason: {
        type: 'string',
        description: 'Why work is paused or resumed.',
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
      if (resume && input.check) {
        throw new UsageError({
          message: '--check belongs to pause',
          fix: 'use othrys pause --task <id> --check',
        })
      }

      if (input.task && input.project) {
        throw new UsageError({
          message: 'Choose one scope',
          fix: 'use --task, --project, or --titan',
        })
      }
    },
    run: async ({
      input,
      titanId,
    }) => {
      if (input.check) {
        const result = checkPause({
          task: input.task,
          project: input.project,
          titan: titanId,
        })
        recordExitCode({ code: result.mayRun ? 0 : 3 })

        return result
      }

      let scope: PauseScope = { titan: true }

      if (input.task) {
        scope = { task: input.task }
      } else if (input.project) {
        scope = { project: input.project }
      }

      return requestPause({
        titanId,
        scope,
        resume,
        meta: meta({
          values: {
            ...input,
            actor: input.actor ?? requestEnv().OTHRYS_ACTOR,
          },
        }),
        ask: input.ask,
        message: input.message,
      })
    },
  })
}

export const pause = pauseCommand({ resume: false })
export const resume = pauseCommand({ resume: true })
