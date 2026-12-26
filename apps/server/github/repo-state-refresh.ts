import type { TitanState } from '#store/model.ts'
import { liveTask, taskDone } from '#tasks/select.ts'

export const REPO_STATE_POLL_MS = 5 * 60_000

interface RepoRefresh {
  repository: string
  at: number
}

export function nextRepoRefresh({
  state,
  dueAt,
}: {
  state: TitanState
  dueAt: Map<string, number>
}): RepoRefresh | undefined {
  const projectsWithLiveTasks = new Set(Object.values(state.cards)
    .filter(card => liveTask({ card }) && !taskDone({ card }) && card.project)
    .map(card => card.project))
  const repositories = (state.projects ?? [])
    .filter(project => projectsWithLiveTasks.has(project.name))
    .flatMap(project => project.github ?? [])
  let next: RepoRefresh | undefined

  for (const name of repositories) {
    const repository = name.toLowerCase()
    const at = dueAt.get(repository) ?? 0

    if (!next || at < next.at) {
      next = {
        repository,
        at,
      }
    }
  }

  return next
}
