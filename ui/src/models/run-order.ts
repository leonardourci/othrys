import type { Candidate, EffectiveDispatch } from '#workers/dispatch-config.ts'

// The one answer to "which accounts can this model run on, in what order" for work in a folder:
// its fixed account, or the folder's project order, or the worker order. Folder-based account
// groups will change only this function.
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
