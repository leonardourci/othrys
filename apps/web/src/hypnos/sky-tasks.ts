import type { useTitan } from '#web-connection/connection.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { agentActivity } from '#workers/activity.ts'
import { knownCards } from '#tasks/select.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'

export interface SkyTask {
  id: string
  titanId: string
  title: string
  titan: string
  icon: string
  state: string
}
type Workspace = ReturnType<typeof useTitan>['workspaces'][number]

export function runningSkyTasks({
  workspaces,
  titans,
}: {
  workspaces: Pick<Workspace, 'state' | 'navigation' | 'actions'>[]
  titans: TitanSummary[]
}): SkyTask[] {
  const tasks: SkyTask[] = []

  for (const workspace of workspaces) {
    const identity = titans.find(titan => titan.id === workspace.navigation.titanId)
    const cards = knownCards({ state: workspace.state })

    for (const card of Object.values(workspace.state.cards)) {
      if (card.id === TITAN_CARD || agentActivity({
        card,
        cards,
      }) !== 'working') {
        continue
      }

      const status = observedStatus({
        card,
        state: workspace.state,
        action: workspace.actions[card.id],
      })

      if (status.kind !== 'working') {
        continue
      }

      tasks.push({
        id: card.id,
        titanId: workspace.navigation.titanId,
        title: card.title,
        titan: identity?.name ?? workspace.navigation.titanId,
        icon: identity?.icon ?? TITAN_MARK,
        state: status.text,
      })
    }
  }

  return tasks
}
