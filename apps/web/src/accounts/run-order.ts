import { harnessAccounts } from '#accounts/account-choice.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'

export const runOrder = ({
  effective,
  candidate,
}: {
  effective?: EffectiveDispatch
  candidate: Pick<Candidate, 'harness' | 'account'>
}): string[] => {
  if (candidate.account) {
    return [candidate.account]
  }

  return effective ? harnessAccounts({
    effective,
    harness: candidate.harness,
  }) : []
}
