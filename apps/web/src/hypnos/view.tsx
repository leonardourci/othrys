import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { useTitan } from '#web-connection/connection.ts'
import { useKept, useStableActions } from '#web-shared/stable.ts'
import { openWorkspaceTarget } from '#web-app/workspace-target.ts'
import { useHypnos, changeHypnos } from './resource.ts'
import { useSkyClock } from './sky-clock.ts'
import { runningSkyTasks, type SkyTask } from './sky-tasks.ts'

type Connection = ReturnType<typeof useTitan>
const NO_TASKS: SkyTask[] = []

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
  const clock = useSkyClock({
    active: enabled,
    connected: connection.connected,
    command: connection.command,
  })
  const appearance = clock.appearance
  const timeZone = clock.timeZone ?? (view?.available ? view.timeZone : 'UTC')
  const running = useKept({
    value: enabled ? runningSkyTasks({
      workspaces: connection.workspaces,
      titans: connection.navigation.titans,
    }) : NO_TASKS,
  })

  const actions = useStableActions({
    actions: {
      switchMode: ({ enabled }: { enabled: boolean }) => {
        if (enabled) {
          setShown(true)
        }

        void changeHypnos({
          command: connection.command,
          enabled,
        }).catch((error: Error) => notify({ text: error.message }))
      },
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
    },
  })
  const titanId = connection.navigation.titanId
  const onTitanPage = connection.navigation.page === 'titan'
  const since = view?.available ? view.period?.startedAt ?? '' : ''
  const message = error || clock.error || (view && !view.available ? view.error : '')
  const supported = view !== null
  const returning = intents.some(intent => ![
    'accepted',
    'refused',
  ].includes(intent.stage))

  return useMemo(
    () => ({
      titanId,
      supported,
      enabled,
      shown: enabled && shown && onTitanPage,
      appearance,
      since,
      timeZone,
      tasks: running,
      error: message,
      returning,
      open,
      close,
      ...actions,
    }),
    [
      titanId,
      supported,
      enabled,
      shown,
      onTitanPage,
      appearance,
      since,
      timeZone,
      running,
      message,
      returning,
      open,
      close,
      actions,
    ],
  )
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
