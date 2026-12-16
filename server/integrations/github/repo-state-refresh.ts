import { loadTitan } from '#core/store.ts'
import { log } from '#core/diagnostics.ts'
import { liveTask } from '#tasks/select.ts'
import { doneSince } from '#tasks/delivery/model.ts'
import { refreshRepoState } from './repo-state.ts'

export const REPO_STATE_POLL_MS = 5 * 60_000

// Repositories of the projects that have a live task, lowercase and without repeats.
export function repositoriesInUse({ titanId }: { titanId: string }): string[] {
  const state = loadTitan({ titanId }).state
  const busy = new Set(Object.values(state.cards)
    .filter(card => liveTask({ card }) && !doneSince({ card }) && card.project)
    .map(card => card.project))

  return [
    ...new Set((state.projects ?? [])
      .filter(project => busy.has(project.name))
      .flatMap(project => project.github ?? [])
      .map(repository => repository.toLowerCase())),
  ]
}

export async function refreshRepoStates({
  titanId,
  checked,
  active,
}: {
  titanId: string
  checked: Map<string, number>
  active(): boolean
}): Promise<void> {
  for (const repository of repositoriesInUse({ titanId })) {
    const previous = checked.get(repository)

    if (!active()) {
      return
    }

    if (previous !== undefined && Date.now() - previous < REPO_STATE_POLL_MS) {
      continue
    }

    checked.set(
      repository,
      Date.now(),
    )

    try {
      await refreshRepoState({
        titanId,
        repository,
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'github.repo-state',
        titanId,
        error,
      })
    }
  }
}
