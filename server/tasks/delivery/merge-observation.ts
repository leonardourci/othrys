import type { Link } from './model.ts'
import type { MergeOutcome } from '#integrations/github/merge-evidence.ts'

export type MergeAttempt = NonNullable<Link['mergeAttempt']>

// Twice what one GitHub call may take, since the attempt is saved before its request starts.
const REQUEST_OVER_MS = 60_000

export const requestOverAt = ({ attempt }: { attempt: MergeAttempt }) =>
  Date.parse(attempt.requestedAt) + REQUEST_OVER_MS

// GitHub says the pull request is still open and the attempt's request can no longer be running, so another may be sent.
// One leaving the merge queue can look unmerged for a moment, so an attempt last seen queued is read once more first.
export const attemptFailed = ({
  attempt,
  outcome,
  at,
}: {
  attempt: MergeAttempt
  outcome: MergeOutcome
  at: string
}) => {
  const notMerged = outcome.outcome === 'unknown' && outcome.notMerged === true

  return notMerged && attempt.outcome === 'unknown' && Date.parse(at) >= requestOverAt({ attempt })
}

export function mergeObservation({
  link,
  outcome,
  at,
}: {
  link: Link
  outcome: MergeOutcome
  at: string
}): Link {
  const observed = { ...link }
  const failed = observed.mergeAttempt && attemptFailed({
    attempt: observed.mergeAttempt,
    outcome,
    at,
  })

  if (failed) {
    // Set and not deleted, since decideLink keeps the saved value of a field the new link leaves out.
    observed.mergeAttempt = undefined
  } else if (observed.mergeAttempt) {
    observed.mergeAttempt = {
      ...observed.mergeAttempt,
      outcome: outcome.outcome,
    }

    if (outcome.outcome === 'merged') {
      delete observed.mergeAttempt.detail
    } else {
      observed.mergeAttempt.detail = outcome.detail
    }
  }

  if (outcome.outcome === 'merged') {
    observed.state = 'merged'
    observed.mergeProof = {
      head: outcome.head,
      commit: outcome.commit,
      confirmedAt: at,
      mergedAt: outcome.mergedAt,
    }
  }

  return observed
}
