import { loadTitan } from '#core/store.ts'
import { log } from '#core/diagnostics.ts'
import { OTHRYS_ACTOR } from '#core/actors.ts'
import { pullRequestMergeEvidence } from '#integrations/github/merge-evidence.ts'
import { mergeCommand } from './merge.ts'
import { completedOutcome, failedChecks, pendingChecks, ranChecks, type Link } from './model.ts'
import { taskLanding } from './rule.ts'

const green = ({ link }: { link: Link }) => link.kind === 'github_pr' && link.state === 'open'
  && !link.draft && !link.mergeAttempt && ranChecks({ checks: link.checks })
  && !failedChecks({ checks: link.checks }) && !pendingChecks({ checks: link.checks })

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

      try {
        await mergeCommand({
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
      }
    }
  }
}
