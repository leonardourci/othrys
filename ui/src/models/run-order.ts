import type { Candidate, EffectiveDispatch } from '#workers/dispatch-config.ts'

export const runOrder = ({
  effective,
  candidate,
  folder,
}: {
  effective?: EffectiveDispatch
  candidate: Pick<Candidate, 'harness' | 'account'>
  folder?: string
}): string[] => {
  if (candidate.account) {
    return [candidate.account]
  }

  const project = folder ? effective?.dispatch.projects[folder]?.[candidate.harness] : undefined

  return project ?? effective?.dispatch.workers[candidate.harness] ?? []
}
