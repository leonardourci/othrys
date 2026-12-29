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
  notify,
}: {
  connection: Connection
  notify({ text }: { text: string }): void
}) {
  const {
    view,
    intents,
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
  const close = useCallback(
    () => setShown(false),
    [],
  )
  const [
    rulesTitan,
    setRulesTitan,
  ] = useState<string>()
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

  const message = clock.error || (view && !view.available ? view.error : '')
  const [
    dismissedError,
    setDismissedError,
  ] = useState('')
  useEffect(
    () => setDismissedError(''),
    [message],
  )

  const titanId = connection.navigation.titanId
  const onTitanPage = connection.navigation.page === 'titan'

  const open = () => {
    setShown(true)

    if (!onTitanPage) {
      void connection.navigate({ url: `/titan/${encodeURIComponent(titanId)}/` })
        .catch((error: Error) => notify({ text: error.message }))
    }
  }

  const actions = useStableActions({
    actions: {
      open,
      openRules: ({ titanId = connection.navigation.titanId }: { titanId?: string } = {}) => {
        setRulesTitan(titanId)

        if (!onTitanPage || titanId !== connection.navigation.titanId) {
          void connection.navigate({ url: `/titan/${encodeURIComponent(titanId)}/` })
            .catch((error: Error) => notify({ text: error.message }))
        }
      },
      closeRules: () => setRulesTitan(undefined),
      dismissError: () => setDismissedError(message),
      switchMode: ({ enabled }: { enabled: boolean }) => {
        if (enabled) {
          open()
        }

        void changeHypnos({
          command: connection.command,
          enabled,
        }).catch((error: Error) => notify({ text: error.message }))
      },
      openTask: ({ task }: { task: SkyTask }) => {
        setShown(false)
        void openWorkspaceTarget({
          navigate: connection.navigate,
          target: {
            titan: task.titanId,
            id: task.id,
          },
        })
          .catch((error: Error) => notify({ text: error.message }))
      },
    },
  })
  const since = view?.available ? view.period?.startedAt ?? '' : ''
  const error = message === dismissedError ? '' : message
  const supported = view !== null
  const returning = intents.some(intent => ![
    'accepted',
    'confirmed',
    'refused',
  ].includes(intent.stage))

  return useMemo(
    () => ({
      titanId,
      rulesTitan,
      supported,
      enabled,
      shown: enabled && shown && onTitanPage,
      appearance,
      since,
      timeZone,
      tasks: running,
      error,
      returning,
      close,
      ...actions,
    }),
    [
      titanId,
      rulesTitan,
      supported,
      enabled,
      shown,
      onTitanPage,
      appearance,
      since,
      timeZone,
      running,
      error,
      returning,
      close,
      actions,
    ],
  )
}

type HypnosView = ReturnType<typeof useHypnosPresentation>
export const HypnosViewContext = createContext<HypnosView | null>(null)

export const useHypnosView = () => {
  const view = useContext(HypnosViewContext)

  if (!view) {
    throw new Error('Hypnos view requires the App context')
  }

  return view
}
