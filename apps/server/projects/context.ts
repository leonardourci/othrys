import { requestCwd } from '#cli/request-context.ts'
import { canonical } from '#store/paths.ts'
import { workerIdentity } from '#workers/worker-identity.ts'
import { folderColumns, projectsFor } from './read.ts'
import { matchesProject } from './identity.ts'
import type { TitanState } from '#store/model.ts'

const GITHUB_HINT = 'Run `othrys github` to see what is open before you file an issue or start on one: it lists the open issues and pull requests of this project.'

export function projectWorkerContext({
  state,
  project: ref,
}: {
  state: TitanState
  project?: string
}): string {
  const project = projectsFor({ state }).find(project => !project.detached && matchesProject({
    project,
    ref,
  }))

  if (!project) {
    return ''
  }

  return project.github?.length ? GITHUB_HINT : ''
}

export function projectHere({
  state,
  actor,
}: {
  state: TitanState
  actor?: string
}): string | undefined {
  const task = workerIdentity({ actor })?.task
  const folder = canonical({ path: requestCwd() })
  const columns = folder ? folderColumns({
    state,
    folder,
  }) : []

  return (task && state.cards[task]?.project) ?? columns[0]
}
