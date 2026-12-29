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
  // Only navigation runs this: opening from Settings sets the Titan before its page is shown.
  useEffect(
    () => setRulesTitan(current => onTitanPage && current === titanId ? current : undefined),
    [
      titanId,
      onTitanPage,
    ],
  )

  const showTitanPage = ({ id }: { id: string }) => {
    if (onTitanPage && id === titanId) {
      return
    }

    void connection.navigate({ url: `/titan/${encodeURIComponent(id)}/` })
      .catch((error: Error) => notify({ text: error.message }))
  }

  const open = () => {
    setShown(true)
    showTitanPage({ id: titanId })
  }

  const returning = intents.some(intent => ![
    'accepted',
    'confirmed',
    'refused',
  ].includes(intent.stage))

  const actions = useStableActions({
    actions: {
      open,
      openRules: ({ titanId }: { titanId: string }) => {
        setRulesTitan(titanId)
        showTitanPage({ id: titanId })
      },
      closeRules: () => setRulesTitan(undefined),
      dismissError: () => setDismissedError(message),
      switchMode: ({ enabled: next }: { enabled: boolean }) => {
        const reviewing = connection.connected && onTitanPage && rulesTitan === titanId

        if (returning || next === enabled || (next && !reviewing)) {
          return
        }

        setRulesTitan(undefined)

        if (next) {
          open()
        }

        void changeHypnos({
          command: connection.command,
          enabled: next,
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
