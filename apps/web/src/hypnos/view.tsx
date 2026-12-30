import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { summaryPath } from './summary-reference.ts'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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

  const closeRulesAfterNavigatingAway = () =>
    setRulesTitan(current => onTitanPage && current === titanId ? current : undefined)

  useEffect(
    closeRulesAfterNavigatingAway,
    [
      titanId,
      onTitanPage,
    ],
  )
  const summary = onTitanPage ? new URLSearchParams(connection.navigation.search).get('hypnos') : null
  const pendingReturn = useRef<symbol>(undefined)
  useLayoutEffect(
    () => () => {
      pendingReturn.current = undefined
    },
    [
      titanId,
      connection.navigation.page,
      connection.navigation.search,
    ],
  )

  const openSummary = ({
    titanId,
    period,
  }: {
    titanId: string
    period?: string
  }) => {
    void connection.navigate({
      url: disclosureValue({
        current: location.pathname + location.search,
        opened: summaryPath({
          titanId,
          period,
        }),
        closed: `/titan/${encodeURIComponent(titanId)}/`,
      }),
    })
      .catch((error: Error) => notify({ text: error.message }))
  }

  const closeSummary = () => {
    if (summary && location.search === connection.navigation.search) {
      void connection.navigate({
        url: location.pathname,
        replace: true,
      })
        .catch((error: Error) => notify({ text: error.message }))
    }
  }

  const showTitanPage = ({ id }: { id: string }) => {
    if (onTitanPage && id === titanId) {
      return
    }

    void connection.navigate({ url: `/titan/${encodeURIComponent(id)}/` })
      .catch((error: Error) => notify({ text: error.message }))
  }

  const show = () => {
    setShown(true)
    closeSummary()
    showTitanPage({ id: titanId })
  }

  const open = () => {
    const showing = disclosureValue({
      current: enabled && shown && onTitanPage && !summary,
      opened: true,
      closed: false,
    })

    if (showing) {
      show()
    } else {
      setShown(false)
      closeSummary()
      showTitanPage({ id: titanId })
    }
  }

  const returning = intents.some(intent => ![
    'accepted',
    'confirmed',
    'refused',
  ].includes(intent.stage))

  const actions = useStableActions({
    actions: {
      open,
      openSummary,
      close: () => {
        pendingReturn.current = undefined
        setShown(false)
        closeSummary()
      },
      commandFor: connection.commandFor,
      openRules: ({ titanId }: { titanId: string }) => {
        setRulesTitan(current => disclosureValue({
          current,
          opened: titanId,
          closed: undefined,
        }))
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
        const intent = Symbol()
        pendingReturn.current = intent
        const origin = location.href

        if (next) {
          show()
        }

        void changeHypnos({
          command: connection.command,
          enabled: next,
        }).then(period => {
          if (period && pendingReturn.current === intent && origin === location.href) {
            openSummary({
              titanId,
              period: period.id,
            })
          }
        })
          .catch((error: Error) => notify({ text: error.message }))
      },
      openTask: ({ task }: { task: Pick<SkyTask, 'id' | 'titanId'> }) => {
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

  const workspaces = summary ? connection.workspaces : undefined

  return useMemo(
    () => ({
      titanId,
      rulesTitan,
      supported,
      enabled,
      shown: !!summary || enabled && shown && onTitanPage,
      summary,
      workspaces,
      appearance,
      since,
      timeZone,
      tasks: running,
      error,
      returning,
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
      summary,
      workspaces,
      actions,
    ],
  )
}

type HypnosView = ReturnType<typeof useHypnosPresentation>
export const HypnosViewContext = createContext<HypnosView | null>(null)

export function SummaryLink({
  destination,
  children,
}: {
  destination: {
    titanId: string
    period: string
  }
  children: ReactNode
}) {
  const view = useContext(HypnosViewContext)

  return (
    <a
      href={summaryPath(destination)}
      onClick={event => {
        const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

        if (view && !modified && !event.defaultPrevented && event.button === 0) {
          event.preventDefault()
          view.openSummary(destination)
        }
      }}
    >
      {children}
    </a>
  )
}

export const useHypnosView = () => {
  const view = useContext(HypnosViewContext)

  if (!view) {
    throw new Error('Hypnos view requires the App context')
  }

  return view
}
