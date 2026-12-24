import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { log } from '#core/diagnostics.ts'
import { OTHRYS_ACTOR } from '#core/actors.ts'
import type { Output } from '#core/cli-support.ts'
import { pullRequestMergeEvidence } from '#integrations/github/merge-evidence.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { mergeCommand } from './merge.ts'
import { completedOutcome, failedChecks, pendingChecks, ranChecks, type Link } from './model.ts'
import { taskLanding } from './rule.ts'

const green = ({ link }: { link: Link }) => link.kind === 'github_pr' && link.state === 'open'
  && !link.draft && !link.mergeAttempt && ranChecks({ checks: link.checks })
  && !failedChecks({ checks: link.checks }) && !pendingChecks({ checks: link.checks })

// One line per pull request, whether the merge confirmed it or a later read did.
export const announceAutoMerge = ({
  titanId,
  task,
  url,
}: {
  titanId: string
  task: string
  url: string
}) => withWriter({
  titanId,
  fn: ({ writer }) => {
    const decision = titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        id: `auto-merged:${url}`,
        at: new Date().toISOString(),
        actor: OTHRYS_ACTOR,
      },
      change: {
        type: 'titan.message',
        data: {
          action: 'send',
          kind: 'routine',
          task,
          titan: titanConfig({
            state: writer.state,
            id: titanId,
          }).titan.id,
          text: `Merged ${url} by itself: every check was green and the project merges automatically.`,
        },
      },
    })

    if ('event' in decision) {
      writer.append({ event: decision.event })
    }
  },
})

export async function mergeGreenPullRequests({ titanId }: { titanId: string }): Promise<void> {
  const { state } = loadTitan({ titanId })

  for (const card of Object.values(state.cards)) {
    const rule = taskLanding({
      state,
      card,
    })

    if (rule?.merge !== 'auto' || rule.landing !== 'pr' || completedOutcome({ outcome: card.outcome })) {
      continue
    }

    for (const link of card.links.filter(link => green({ link }))) {
      const evidence = await pullRequestMergeEvidence({ url: link.url })

      if (evidence.problems.length) {
        continue
      }

      let outcome: Output

      try {
        outcome = await mergeCommand({
          titanId,
          ref: card.id,
          url: link.url,
          meta: {
            id: `auto-merge:${link.url}:${evidence.head}`,
            at: new Date().toISOString(),
            actor: OTHRYS_ACTOR,
          },
          readEvidence: async () => evidence,
          checksLimit: 0,
        })
      } catch (error) {
        log({
          level: 'warn',
          operation: 'merge.auto',
          titanId,
          taskId: card.id,
          error,
        })
        continue
      }

      if (outcome.merge === 'merged') {
        await announceAutoMerge({
          titanId,
          task: card.id,
          url: link.url,
        })
      }
    }
  }
}
