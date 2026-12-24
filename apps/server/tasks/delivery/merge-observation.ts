import type { Link } from './model.ts'
import type { MergeOutcome } from '#integrations/github/merge-evidence.ts'

export type MergeAttempt = NonNullable<Link['mergeAttempt']>

const REQUEST_OVER_MS = 60_000

export const requestOverAt = ({ attempt }: { attempt: MergeAttempt }) =>
  Date.parse(attempt.requestedAt) + REQUEST_OVER_MS

export const attemptFailed = ({
  attempt,
  outcome,
  at,
}: {
  attempt: MergeAttempt
  outcome: MergeOutcome
  at: string
}) => {
  const notMerged = outcome.outcome === 'unknown' && outcome.confirmedNotMergedOrQueued === true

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
