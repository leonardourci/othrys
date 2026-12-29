import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { useTitan } from '#web-connection/connection.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'
import { openWorkspaceTarget } from '#web-app/workspace-target.ts'
import { useHypnos, changeHypnos } from './resource.ts'
import { useSkyClock } from './sky-clock.ts'
import type { SkyTask } from './sky-scene.tsx'

type Connection = ReturnType<typeof useTitan>

export function useHypnosPresentation({
  connection,
  navigate,
  notify,
}: {
  connection: Connection
  navigate: Connection['navigate']
  notify({ text }: { text: string }): void
}) {
  const {
    view,
    intents,
    error,
  } = useHypnos()
  const enabled = !!view?.available && view.active
  const [
    shown,
    setShown,
  ] = useState(true)
  useEffect(
    () => {
      if (enabled) {
        setShown(true)
      }
    },
    [enabled],
  )
  const open = useCallback(
    () => setShown(true),
    [],
  )
  const close = useCallback(
    () => setShown(false),
    [],
  )
  const timeZone = view?.available ? view.timeZone : 'UTC'
  const appearance = useSkyClock({
    active: enabled,
    timeZone,
    coordinates: view?.available ? view.coordinates : undefined,
  })
  const tasks: SkyTask[] = []

  for (const workspace of connection.workspaces) {
    const identity = connection.navigation.titans.find(titan =>
      titan.id === workspace.navigation.titanId)

    for (const card of Object.values(workspace.state.cards)) {
      if (card.id === TITAN_CARD || (card.sessionActivity ?? card.activity) !== 'working') {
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

  const switchMode = ({ enabled }: { enabled: boolean }) => {
    if (enabled) {
      setShown(true)
    }

    void changeHypnos({
      command: connection.command,
      enabled,
    }).catch((error: Error) => notify({ text: error.message }))
  }

  return {
    titanId: connection.navigation.titanId,
    supported: view !== null,
    enabled,
    shown: enabled && shown && connection.navigation.page === 'titan',
    appearance,
    since: view?.available ? view.period?.startedAt ?? '' : '',
    timeZone,
    tasks,
    error: error || (view && !view.available ? view.error : ''),
    returning: intents.some(intent => intent.stage === 'unknown'),
    open,
    close,
    switchMode,
    openTask: ({ task }: { task: SkyTask }) => {
      setShown(false)
      void openWorkspaceTarget({
        navigate,
        target: {
          titan: task.titanId,
          id: task.id,
        },
      })
        .catch((error: Error) => notify({ text: error.message }))
    },
  }
}

export type HypnosView = ReturnType<typeof useHypnosPresentation>
export const HypnosViewContext = createContext<HypnosView | null>(null)

export const useHypnosView = () => {
  const view = useContext(HypnosViewContext)

  if (!view) {
    throw new Error('Hypnos view requires the App context')
  }

  return view
}
