import { disclosureValue, useDisclosure } from '#web-shared/ui/disclosure.ts'
import type { SavedNote } from '#chat/note-reference.ts'
import { log } from '#web-app/log.ts'
import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from './task-view.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { ProfileSurface } from '#web-app/profile-surface.tsx'
import { FloatingCard, useCardInUse } from './floating-cards.tsx'
import { useCardSize } from './presentation.ts'
import { Resize, type PanelSize } from '#web-shared/ui/resize.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { TaskCardDrag, TaskDragHandle } from './card-drag.tsx'
import { CardSummary, TaskLabels, cardTint } from './card-summary.tsx'
import { AgentDetails } from '#web-agents/agent-details.tsx'
import { CardReviews } from '#web-deslop/card-reviews.tsx'
import { memo, useCallback, useMemo, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { SentPlace } from '#chat/comment-message.ts'
import type { Card as CardData, SavedLabelColor } from '#tasks/model.ts'
import { CardText } from './card-text.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { CardShell, CardContent, CardHeading, CardPanel, CardSection } from './card-shell.tsx'
import { TaskDescription, TaskTitle } from './task-text.tsx'
import type { ObservedStatus } from './observed-status.ts'
import { clickTogglesCard } from './card-click.ts'
import type { Command } from '#web-connection/connection.ts'
import { cardState } from './view.ts'
import { savedWorkNote } from '#projects/model.ts'
import { currentState, neverStarted } from '#tasks/card-status.ts'
import { waitingCardInput } from '#workers/model.ts'
import { useCardAgent } from '#web-agents/card-agent.tsx'
import { sendTaskStart } from '#web-chat/message-delivery.ts'
import { Tabs, panelId, tabId } from '#web-shared/ui/tabs.tsx'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { harnessName } from '#web-agents/view.ts'

import { REST_DELAY, Tooltip } from '#web-shared/ui/tooltip.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { relativeTime } from './brief.ts'
import { CardLinks } from './card-links.tsx'
import { PLACE_LOST } from '#web-drawings/drawing-page.tsx'
import { ComputerRow } from '#web-computer/computer-row.tsx'
import { ComputerView } from '#web-computer/computer-view.tsx'
import { useOpenComputer } from '#web-computer/open-computer.ts'
import { useComputerUse } from '#web-computer/uses.ts'
import { DrawingTile } from '#web-drawings/drawing-tile.tsx'
import { DrawingView } from '#web-drawings/drawing-view.tsx'
import { drawingShown, useOpenDrawing } from '#web-drawings/open-drawing.ts'
import { ShowPlaceContext } from '#web-drawings/show-place.ts'
import { useDrawingPages } from '#web-drawings/use-addresses.ts'
import { TaskTotals } from './task-totals.tsx'
import { KeptCopy, SavedWork } from './kept-copy.tsx'
import { CardState } from './card-state.tsx'
import { ACTIONS_TRIGGER, HoverActions } from '#web-shared/ui/hover-actions.tsx'
import type { CurrentAction } from '#chat/calls.ts'
import type { DoneAfterHours } from '#settings/model.ts'

const STATE_SOURCE = {
  review: 'Pull request update',
  note: "Worker's status note",
}

const FLOATING_SHELL = 'chat-layout task-chat-layout h-full max-phone:rounded-none max-phone:border-0 max-phone:pt-screen-card-top max-phone:pb-screen-card-bottom'
const FLOATING_SOURCE = 'border-gold-line!'
const SUMMARY_AND_CHAT_LAYOUT = '[&>.task-chat]:min-h-card-chat [&>.task-chat]:border-t [&>.task-chat]:pt-2'
const SUMMARY_BESIDE_CHAT_LAYOUT = '[&>.task-chat]:min-w-0 [&>.task-chat]:flex-1 [&>.task-chat]:border-l'
const SMALLEST_FOCUS_PANEL = 240
const SMALLEST_SUMMARY = 96
const SUMMARY_ONLY_LAYOUT = '[&>.task-chat]:hidden'
const CONTEXT_TAB = {
  id: 'context',
  label: 'Summary',
}
const ACTIVITY_TAB = {
  id: 'activity',
  label: 'Activity',
}
const CARD_TABS = [
  CONTEXT_TAB,
  ACTIVITY_TAB,
]
const PHONE_CARD_TABS = [
  CONTEXT_TAB,
  {
    id: 'chat',
    label: 'Chat',
  },
  ACTIVITY_TAB,
]

const awaitsStart = ({ card }: { card: CardData }) =>
  neverStarted({ card }) && !card.replies?.some(reply => waitingCardInput({ reply }))

function StartTip({
  card,
  command,
  connected,
  notify,
}: {
  card: CardData
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const { agent } = useCardAgent({
    identity: card.key,
    card,
    command,
    connected,
  })
  const [
    starting,
    setStarting,
  ] = useState(false)

  return (
    <Tooltip content="Start">
      <IconButton
        label="Start"
        disabled={!card.updatedAt || starting}
        onClick={() => {
          setStarting(true)
          sendTaskStart({
            command,
            card: card.id,
            text: card.brief?.trim() || card.title,
            // A failed start raises the revision, so the next press is a new send; a double press repeats this one.
            id: `${card.id}:start:${card.revision}`,
            agent,
          }).catch((error: Error) => notify({ text: error.message }))
            .finally(() => setStarting(false))
        }}
        icon="play"
        size="compact"
      />
    </Tooltip>
  )
}

const cardTab = ({ id }: { id: string }) => id === 'activity' || id === 'chat' ? id : 'context'

const cardLayout = ({
  chatOnly,
  chatBelow,
  chatBeside,
}: {
  chatOnly: boolean
  chatBelow: boolean
  chatBeside: boolean
}) => {
  if (chatOnly) {
    return ''
  }

  if (chatBeside) {
    return SUMMARY_BESIDE_CHAT_LAYOUT
  }

  return chatBelow ? SUMMARY_AND_CHAT_LAYOUT : SUMMARY_ONLY_LAYOUT
}

const detailsLayoutOf = ({
  chatBelow,
  chatBeside,
}: {
  chatBelow: boolean
  chatBeside: boolean
}) => {
  if (chatBelow) {
    return 'mb-2 basis-1/2'
  }

  return chatBeside ? 'min-h-0 flex-none' : 'min-h-0 flex-1'
}

const summaryHeights = ({ panel }: { panel: HTMLElement }): PanelSize => {
  const chat = panel.nextElementSibling as HTMLElement
  const smallestChat = parseFloat(getComputedStyle(chat).minHeight)

  return {
    now: panel.offsetHeight,
    min: SMALLEST_SUMMARY,
    max: panel.offsetHeight + chat.offsetHeight - smallestChat,
  }
}

const summaryWidths = ({ panel }: { panel: HTMLElement }): PanelSize => ({
  now: panel.offsetWidth,
  min: SMALLEST_FOCUS_PANEL,
  max: panel.offsetWidth
    + (panel.nextElementSibling as HTMLElement).offsetWidth - SMALLEST_FOCUS_PANEL,
})

const summaryBasis = ({ width }: { width?: number }) => {
  const insets = '2 * var(--chat-pad)'
  const chosen = width === undefined ? `calc(50% - ${insets})` : `${width}px`

  return `clamp(${SMALLEST_FOCUS_PANEL}px, ${chosen}, calc(100% - ${SMALLEST_FOCUS_PANEL}px - ${insets}))`
}

export const TitanCard = memo(function TitanCard({
  card,
  statusOverride,
  sortScope,
  rootColumn,
  rootScope,
  titanId,
  chat,
  progress,
  hasChildren,
  childrenOpen,
  toggleChildren,
  labelColors,
  selected,
  open,
  recoverSelection,
  tabIndex,
  command,
  connected,
  children,
  doneAfterHours,
  notify,
  action,
}: {
  statusOverride?: ObservedStatus
  sortScope?: string
  rootColumn?: string
  rootScope?: string
  titanId: string
  chat?: ReactNode
  progress?: string
  hasChildren?: boolean
  childrenOpen?: boolean
  toggleChildren?(): void
  card: CardData
  action?: CurrentAction
  labelColors?: SavedLabelColor[]
  doneAfterHours?: DoneAfterHours
  notify({ text }: { text: string }): void
  selected: boolean
  open({
    id,
    pointer,
    focusPanel,
  }: {
    id: string
    pointer?: boolean
    focusPanel?: boolean
  }): Promise<boolean>
  recoverSelection({ id }: { id: string }): void
  tabIndex: number
  command: Command
  connected: boolean
  children?: ReactNode
}) {
  const inlineElement = useRef<HTMLElement>(null)
  const floatElement = useRef<HTMLElement>(null)
  const element = selected ? floatElement : inlineElement
  const phone = phoneLayout({ width: useWorkspaceViewport().width })
  const phoneTabs = phone && selected
  const inUse = useCardInUse({ id: card.id }) && selected
  const [
    focusAsked,
    setFocusAsked,
  ] = useState(false)
  const tabsId = useId()
  const [
    tab,
    setTab,
  ] = useSessionView<'context' | 'activity' | 'chat'>({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'tab',
    }),
    initial: 'context',
  })
  useEffect(
    () => {
      if (!selected) {
        setTab('context')
      }
    },
    [selected],
  )
  const [
    openDrawing,
    setOpenDrawing,
  ] = useOpenDrawing({
    titanId,
    task: card.id,
  })
  const [
    chatOverDrawing,
    ,
    closeChatOverDrawing,
    showChatOverDrawing,
  ] = useDisclosure({ initial: false })
  const wasInUse = useRef(inUse)
  useEffect(
    () => {
      if (wasInUse.current && !inUse) {
        setOpenDrawing(null)
        setComputerOpen(false)
        setFocusAsked(false)
      }

      wasInUse.current = inUse
    },
    [inUse],
  )
  const use = useComputerUse({
    titanId,
    task: card.id,
  })
  const [
    computerOpen,
    setComputerOpen,
  ] = useOpenComputer({
    titanId,
    task: card.id,
  })
  const computer = inUse && computerOpen
  const drawing = inUse && !computer ? drawingShown({
    open: openDrawing,
    card,
  }) : undefined
  const besideChat = computer || drawing !== undefined
  // KEEP: Opened by name from here on, so it stays open once this look has made it old news.
  const asked = inUse && openDrawing !== null && openDrawing.name !== drawing?.name
  useEffect(
    () => {
      if (asked) {
        setOpenDrawing(drawing ? { name: drawing.name } : null)
      }
    },
    [asked],
  )
  const showPlace = useCallback(
    ({
      place,
      words,
    }: {
      place: SentPlace
      words: string
    }) => {
      const matches = card.drawings?.filter(({
        name,
        title,
        versions,
      }) =>
        (place.name === undefined ? title === place.title : name === place.name)
        && versions.some(({ number }) => number === place.version)) ?? []
      const marked = matches.length === 1 ? matches[0] : undefined

      if (!marked || !place.selector) {
        notify({ text: 'This place is no longer on the card’s drawings' })

        return
      }

      closeChatOverDrawing()
      setOpenDrawing({
        name: marked.name,
        version: marked.versions.at(-1)?.number === place.version ? undefined : place.version,
        place: {
          selector: place.selector,
          words,
          steps: place.steps,
          pressedAt: performance.now(),
        },
      })
    },
    [
      card.drawings,
      notify,
      setOpenDrawing,
    ],
  )
  const { address: drawingAddress } = useDrawingPages({
    card,
    titanId,
    command,
    connected,
    wanted: selected,
  })
  const contextScroll = useRememberedScroll({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'contextScroll',
    }),
    active: selected && tab === 'context',
  })
  const activityScroll = useRememberedScroll({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'activityScroll',
    }),
    active: selected && tab === 'activity',
  })
  const visibleTab = !phoneTabs && tab === 'chat' ? 'context' : tab
  const chatTab = visibleTab === 'chat'
  const chatOnly = besideChat || (phoneTabs && chatTab)
  const focused = inUse && focusAsked && !phone
  const chatBeside = focused && !besideChat
  const chatBelow = !chatOnly && !phoneTabs && !chatBeside
  const openLayout = cardLayout({
    chatOnly,
    chatBelow,
    chatBeside,
  })
  const {
    saved: savedHeight,
    save: saveHeight,
  } = useCardSize({ field: 'summaryHeight' })
  const {
    saved: savedSummaryWidth,
    save: saveSummaryWidth,
  } = useCardSize({ field: 'focusSummaryWidth' })
  const [
    draggedSummaryWidth,
    setDraggedSummaryWidth,
  ] = useState<number | null>(null)
  const summaryWidth = draggedSummaryWidth ?? savedSummaryWidth
  const detailsLayout = detailsLayoutOf({
    chatBelow,
    chatBeside,
  })
  const contentMargin = chatBeside ? 'mx-(--chat-pad)' : 'mx-(--chat-inset)'
  const besideStyle = chatBeside ? { flexBasis: summaryBasis({ width: summaryWidth }) } : {}
  const [
    draggedHeight,
    setDraggedHeight,
  ] = useState<number | null>(null)
  const [
    now,
    setNow,
  ] = useState(Date.now)
  useEffect(
    () => {
      const timer = setInterval(
        () => setNow(Date.now()),
        30_000,
      )

      return () => clearInterval(timer)
    },
    [],
  )
  const status = statusOverride ?? cardState({
    card,
    hours: doneAfterHours,
    connected,
    action,
    now,
  })
  const tint = cardTint({
    card,
    colors: labelColors,
  })
  const answered = card.workerLog?.latest.code === 'needs-you' && !card.needsYou
  const said = answered ? undefined : currentState({ card })
  const stateSource = said ? STATE_SOURCE[said.source] : undefined
  const factual = said ? {
    role: 'assistant' as const,
    text: said.text,
    at: said.at,
  } : undefined

  const canStop = connected && card.agent?.host === 'othrys'
    && (card.sessionActivity ?? card.activity) === 'working'

  const labels = (
    <TaskLabels
      card={card}
      colors={labelColors}
    />
  )
  const summary = (
    <CardSummary
      card={card}
      status={status}
      now={now}
      progress={progress}
      hasChildren={hasChildren}
      childrenOpen={childrenOpen}
    />
  )
  const summaryActions = useStableActions({
    actions: {
      open: ({ pointer }: { pointer: boolean }) => void open({
        id: card.id,
        pointer,
      }),
    },
  })
  const closedSummary = useMemo(
    () => (
      <CardSummary
        card={card}
        status={status}
        now={now}
        progress={progress}
        hasChildren={hasChildren}
        childrenOpen={childrenOpen}
        toggleChildren={toggleChildren}
        expanded={selected}
        open={summaryActions.open}
        agentDetails={card.agent ? <AgentDetails card={card} command={command} /> : undefined}
        tabIndex={tabIndex}
      />
    ),
    [
      card,
      status,
      now,
      progress,
      hasChildren,
      childrenOpen,
      toggleChildren,
      summaryActions,
      command,
      tabIndex,
      selected,
    ],
  )
  const attachInline = useCallback(
    // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
    (node: HTMLElement | null) => {
      inlineElement.current = node
    },
    [],
  )
  const attachFloat = useCallback(
    // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
    (node: HTMLElement | null) => {
      floatElement.current = node
    },
    [],
  )
  const panel = ({ id }: { id: 'context' | 'activity' }) => ({
    role: 'tabpanel',
    id: panelId({
      prefix: tabsId,
      id,
    }),
    'aria-labelledby': tabId({
      prefix: tabsId,
      id,
    }),
    hidden: tab !== id,
    tabIndex: 0,
  })
  const showsActivity = tab === 'activity'

  const click = ({
    currentTarget,
    target,
  }: MouseEvent<HTMLElement>) => {
    if (clickTogglesCard({
      card: currentTarget,
      target: target instanceof Element ? target : null,
      selecting: !!window.getSelection()?.toString(),
    })) {
      open({
        id: card.id,
        pointer: true,
      })
    }
  }

  const menuActions = useStableActions({
    actions: {
      close: () => {
        if (focused) {
          setFocusAsked(false)
        } else {
          void open({ id: card.id })
        }
      },
      focus: () => {
        setFocusAsked(true)

        if (!selected) {
          void open({
            id: card.id,
            pointer: true,
          })
        }
      },
      pause: () => command({
        name: card.pause ? 'resume' : 'pause',
        args: [
          '--task',
          card.id,
          '--reason',
          'Paused by owner',
          '--event-id',
          crypto.randomUUID(),
        ],
      }).catch((error: Error) => notify({ text: error.message })),
      stop: async () => {
        try {
          await command({
            name: 'task',
            args: [
              'stop',
              card.id,
            ],
          })
        } catch (error) {
          notify({ text: (error as Error).message })
        }
      },
      review: () => command({
        name: 'deslop',
        args: [
          card.reviewSwitch ? '--off' : '--on',
          '--task',
          card.id,
          '--event-id',
          crypto.randomUUID(),
        ],
      }).catch((error: Error) => notify({ text: error.message })),
      pin: () => command({
        name: 'task',
        args: [
          card.pinned ? 'unpin' : 'pin',
          card.id,
          '--event-id',
          crypto.randomUUID(),
        ],
      }).catch((error: Error) => notify({ text: error.message })),
      removeParent: () => command({
        name: 'task',
        args: [
          'parent',
          card.id,
          'none',
          '--event-id',
          crypto.randomUUID(),
        ],
      }).catch((error: Error) => notify({ text: error.message })),
      hide: async () => {
        const wasSelected = selected

        try {
          const saving = command({
            name: 'task',
            args: [
              'hide',
              card.id,
              '--event-id',
              crypto.randomUUID(),
            ],
          })

          if (wasSelected) {
            await open({ id: card.id })
          }

          await saving
        } catch (error) {
          if (wasSelected) {
            recoverSelection({ id: card.id })
          }

          notify({ text: (error as Error).message })
        }
      },
    },
  })
  const savedForStart = awaitsStart({ card }) && !card.hidden && !card.outcome && !card.needsYou
  const canPause = !card.hidden && (!savedForStart || Boolean(card.pause))
  const pinLabel = card.pinned ? 'Unpin' : 'Pin'
  const hoverActions = useMemo(
    () => (
      <HoverActions key={focused ? 'focused' : 'floating'} anchor={element}>
        {!selected && !card.hidden && (
          <TaskDragHandle
            className="max-phone:hidden"
            label={`Move ${card.title}`}
            disabled={!connected}
            icon="grip"
            size="compact"
          />
        )}
        <Tooltip content={pinLabel}>
          <IconButton
            label={pinLabel}
            className={card.pinned ? 'bg-gold-wash text-gold' : ''}
            disabled={!connected}
            onClick={menuActions.pin}
            icon={card.pinned ? 'pinned' : 'pin'}
            size="compact"
          />
        </Tooltip>
        {savedForStart && !card.pause && (
          <StartTip
            card={card}
            command={command}
            connected={connected}
            notify={notify}
          />
        )}
        {canPause && (
          <Tooltip content={card.pause ? 'Resume task' : 'Pause task'}>
            <IconButton
              label={card.pause ? 'Resume task' : 'Pause task'}
              disabled={!connected}
              onClick={menuActions.pause}
              icon={card.pause ? 'play' : 'pause'}
              size="compact"
            />
          </Tooltip>
        )}
        {canStop && (
          <IconButton
            label="Stop worker"
            title="Stop worker"
            onClick={menuActions.stop}
            icon="stop_outline"
            size="compact"
          />
        )}
        {card.parentId && (
          <Tooltip content="Remove from parent">
            <IconButton
              label="Remove from parent"
              disabled={!connected}
              onClick={menuActions.removeParent}
              icon="outdent"
              size="compact"
            />
          </Tooltip>
        )}
        {card.reviewSwitch !== undefined && (
          <Tooltip content={card.reviewSwitch ? 'Skip the review' : 'Review with deslop'}>
            <IconButton
              label="Review with deslop"
              aria-pressed={card.reviewSwitch}
              className={card.reviewSwitch ? 'bg-gold-wash text-gold' : 'text-muted'}
              disabled={!connected}
              onClick={menuActions.review}
              icon="lint"
              size="compact"
            />
          </Tooltip>
        )}
        {!phone && !focused && (
          <Tooltip content="Focus">
            <IconButton
              label="Focus"
              onClick={menuActions.focus}
              icon="open"
              size="compact"
            />
          </Tooltip>
        )}
        {!card.hidden && (
          <Tooltip content="Hide">
            <IconButton
              label="Hide"
              disabled={!connected}
              onClick={menuActions.hide}
              icon="hide"
              size="compact"
            />
          </Tooltip>
        )}
      </HoverActions>
    ),
    [
      element,
      card,
      savedForStart,
      canPause,
      pinLabel,
      command,
      notify,
      selected,
      phone,
      focused,
      connected,
      canStop,
      menuActions,
    ],
  )

  const savedWork = savedWorkNote({ copy: card.copy })

  const leaveView = () => {
    if (computer) {
      setComputerOpen(false)
    } else if (drawing) {
      setOpenDrawing(null)
    } else {
      setFocusAsked(false)
    }
  }

  const cardShell = ({ floating }: { floating: boolean }) => (
    <TaskCardDrag
      item={{
        id: card.id,
        kind: 'task',
        scope: sortScope ?? '',
        titan: titanId,
        parent: card.parentId,
        root: rootColumn && rootScope ? {
          column: rootColumn,
          scope: rootScope,
        } : undefined,
        hasChildren,
        open: selected,
        overlay: (
          <div><CardShell lifted tint={tint}><CardContent>{summary}</CardContent></CardShell></div>
        ),
      }}
      disabled={{
        draggable: !connected || card.hidden === true,
        droppable: !connected || card.hidden === true,
      }}
      floating={floating}
      layout={false}
      className={`${floating ? FLOATING_SHELL : ''} ${selected && !floating ? FLOATING_SOURCE : ''}`}
      elementRef={floating ? attachFloat : attachInline}
      selected={floating}
      data-task={floating || !selected ? card.id : undefined}
      data-task-titan={titanId}
      data-tab={floating ? tab : undefined}
      tint={tint}
      onClick={floating ? undefined : click}
      data-sort-id={floating ? undefined : card.id}
      data-sort-kind={floating ? undefined : 'task'}
      data-sort-scope={floating ? undefined : sortScope}
      data-sort-disabled={!connected || card.hidden === true}
      data-parent={card.parentId}
      data-has-children={hasChildren}

    >
      <CardContent className={floating ? '-mx-2.25 px-2.25' : ''}>
        <header
          data-card-header
          className={floating ? `${contentMargin} flex shrink-0 flex-col gap-1.5` : 'contents'}
        >
          {!floating && closedSummary}
          {!floating && !selected && use && (
            <ComputerRow
              use={use}
              open={() => {
                setComputerOpen(true)
                void open({
                  id: card.id,
                  pointer: true,
                })
              }}
            />
          )}
          {floating && (
            <>
              <CardState
                card={card}
                status={status}
                now={now}
                tooltips
                compact={!floating}
                progress={progress}
              >
                {card.agent && (
                  <Tooltip
                    delay={REST_DELAY}
                    under=".card"
                    content={<AgentDetails card={card} command={command} />}
                    interactive
                    label="Agent details"
                  >
                    <span className="card-agent ml-auto inline-flex text-muted" tabIndex={0} aria-label={harnessName({ provider: card.agent.provider })}>
                      <Icon name={card.agent.provider} />
                    </span>
                  </Tooltip>
                )}
              </CardState>
              <CardHeading
                title={card.title}
              >
                <TaskTitle
                  titanId={titanId}
                  card={card}
                  command={command}
                  notify={notify}
                  aria-controls={panelId({
                    prefix: tabsId,
                    id: 'context',
                  })}
                  data-card={card.id}
                  tabIndex={tabIndex}
                />
              </CardHeading>
            </>
          )}
          {floating && (
            <div className={`flex min-w-0 items-center justify-between gap-2 ${besideChat ? 'hidden' : ''}`}>
              {!besideChat && (
                <Tabs
                  divider={false}
                  prefix={tabsId}
                  label="Card sections"
                  selected={visibleTab}
                  select={({ id }) => setTab(cardTab({ id }))}
                  tabs={phoneTabs ? PHONE_CARD_TABS : CARD_TABS}
                />
              )}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {hasChildren && toggleChildren && (
                  <IconButton
                    icon={childrenOpen ? 'fold_tasks' : 'unfold_tasks'}
                    label={`Sub-tasks of ${card.title}`}
                    title={childrenOpen ? 'Fold sub-tasks' : 'Unfold sub-tasks'}
                    aria-expanded={childrenOpen}
                    onClick={toggleChildren}
                  />
                )}
                {!besideChat && (
                  <IconButton
                    icon="close"
                    label="Close"
                    aria-keyshortcuts="Escape"
                    onClick={menuActions.close}
                  />
                )}
              </div>
            </div>
          )}
        </header>
        {floating && (
          <div className={`card-open-content flex min-h-0 flex-1 pt-1.5 ${chatBeside ? '' : 'flex-col'} ${openLayout}`}>
            <div
              hidden={chatOnly}
              className={`card-details relative flex min-w-0 flex-col [&[hidden]]:hidden ${contentMargin} ${detailsLayout}`}
              style={runtimeStyle(chatBelow ? {
                flexBasis: draggedHeight ?? savedHeight,
                minHeight: SMALLEST_SUMMARY,
              } : besideStyle)}
            >
              <CardPanel ref={contextScroll.ref} {...panel({ id: 'context' })}>
                {card.notices?.map(notice => (
                  <div
                    key={JSON.stringify([
                      notice.task,
                      notice.reason,
                      notice.clear,
                    ])}
                    className="text-meta text-gold"
                  >
                    <RichText text={`${notice.reason}. ${notice.clear}`} />
                  </div>
                ))}
                {card.links.map(link => link.unread && (
                  <div key={link.url} className={`text-meta ${link.unread.clear ? 'text-gold' : 'text-muted'}`}>
                    <RichText
                      text={[
                        link.unread.reason,
                        link.unread.clear,
                      ].filter(Boolean).join(': ')}
                    />
                  </div>
                ))}
                {card.copy?.state === 'flagged' && (
                  <KeptCopy
                    task={card.id}
                    reason={card.copy.reason ?? ''}
                    canDiscard={card.copy.via === 'worktree'}
                    connected={connected}
                    command={command}
                    notify={notify}
                  />
                )}
                {card.copy?.state !== 'flagged' && savedWork && (
                  <SavedWork note={savedWork} />
                )}
                <TaskTotals card={card} now={now} />
                {use && (
                  <CardSection heading="Computer">
                    <ComputerRow use={use} open={() => setComputerOpen(true)} />
                  </CardSection>
                )}
                {!!card.drawings?.length && (
                  <CardSection heading={card.drawings.length === 1 ? 'Drawing' : 'Drawings'}>
                    {card.drawings.map(shown => (
                      <DrawingTile
                        key={shown.name}
                        drawing={shown}
                        address={drawing ? undefined : drawingAddress({
                          name: shown.name,
                          version: shown.versions.at(-1)!.number,
                        })}
                        now={now}
                        open={() => setOpenDrawing(disclosureValue({
                          current: openDrawing,
                          opened: { name: shown.name },
                          closed: null,
                          same: ({
                            current,
                            opened,
                          }) => current?.name === opened?.name,
                        }))}
                      />
                    ))}
                  </CardSection>
                )}
                <CardLinks links={card.links} expanded />
                <CardReviews
                  card={card}
                  command={command}
                  connected={connected}
                  now={now}
                />
                <TaskDescription
                  titanId={titanId}
                  card={card}
                  command={command}
                  notify={notify}
                />
                {card.needsYou && (
                  <CardSection heading="Needs you">
                    <CardText card={card} text={card.needsYou.text} />
                  </CardSection>
                )}
                {card.intent && (
                  <CardSection heading="Intent" className="card-intent">
                    <CardText card={card} text={card.intent} />
                  </CardSection>
                )}
                {factual && !card.needsYou && (
                  <CardSection heading="Latest update" className="card-current-state">
                    <CardText card={card} text={factual.text} />
                    <p className="muted small">{stateSource}, {relativeTime({
                      at: factual.at,
                      now,
                    })}
                    </p>
                  </CardSection>
                )}
                {labels}
              </CardPanel>
              <CardPanel ref={activityScroll.ref} {...panel({ id: 'activity' })}>
                {showsActivity && children}
              </CardPanel>
              {chatBeside && (
                <Resize
                  label="Resize summary width"
                  edge="inner-right"
                  value={savedSummaryWidth}
                  min={SMALLEST_FOCUS_PANEL}
                  measure={summaryWidths}
                  onPreview={({ value }) => setDraggedSummaryWidth(value)}
                  onCommit={saveSummaryWidth}
                  onReset={() => saveSummaryWidth({})}
                />
              )}
              {chatBelow && (
                <Resize
                  label="Resize summary"
                  edge="bottom"
                  value={savedHeight}
                  min={SMALLEST_SUMMARY}
                  measure={summaryHeights}
                  onPreview={({ value }) => setDraggedHeight(value)}
                  onCommit={saveHeight}
                  onReset={() => saveHeight({})}
                />
              )}
            </div>
            <ShowPlaceContext value={showPlace}>{chat}</ShowPlaceContext>
          </div>
        )}
      </CardContent>
      {floating && besideChat && phoneTabs && (
        <IconButton
          icon="close"
          label="Close chat"
          className="absolute top-1.5 right-1.5 z-2"
          onClick={closeChatOverDrawing}
        />
      )}
      {floating === selected && !besideChat && (
        <>
          <span className={`card-actions-trigger absolute top-1.5 right-1.5 z-2 hidden bg-inherit touch:flex ${floating ? 'max-phone:top-screen-card-actions' : ''}`}>
            <IconButton
              label="Card actions"
              icon="more"
              size="compact"
              {...{ [ACTIONS_TRIGGER]: '' }}
            />
          </span>
          {hoverActions}
        </>
      )}
    </TaskCardDrag>
  )

  return (
    <ProfileSurface name="task" titanId={titanId}>
      {cardShell({ floating: false })}
      {selected && (
        <FloatingCard
          id={card.id}
          title={card.title}
          focused={focused}
          chatShown={chatOverDrawing}
          leave={leaveView}
          drawing={computer ? (
            <ComputerView
              title={card.title}
              use={use}
              phone={phoneTabs}
              act={({ action }) => void command({
                name: 'computer',
                args: [
                  '--task',
                  card.id,
                  '--do',
                  action,
                ],
              }).catch((error: Error) => notify({ text: error.message }))}
              notify={notify}
              showChat={showChatOverDrawing}
              close={() => setComputerOpen(false)}
            />
          ) : drawing && (
            <DrawingView
              key={drawing.name}
              titanId={titanId}
              task={card.id}
              drawing={drawing}
              version={openDrawing?.version}
              place={openDrawing?.place}
              address={({ version }) => drawingAddress({
                name: drawing.name,
                version,
              })}
              phone={phoneTabs}
              showVersion={({ version }) => setOpenDrawing({
                name: drawing.name,
                version,
              })}
              showChat={showChatOverDrawing}
              readFollowing={async ({ version }) => {
                const receipt = await command({
                  name: 'drawings',
                  args: [
                    'context',
                    card.id,
                    drawing.name,
                    String(version),
                  ],
                })

                return receipt.notes as SavedNote[]
              }}
              showNote={({ note }) => {
                if (note.drawing) {
                  showPlace({
                    place: note.drawing,
                    words: note.quote,
                  })
                }
              }}
              lost={() => notify({ text: PLACE_LOST })}
              seen={({ version }) => {
                command({
                  name: 'drawings',
                  args: [
                    'seen',
                    card.id,
                    drawing.name,
                    String(version),
                  ],
                }).catch(error => log({
                  level: 'warn',
                  operation: 'page.drawing-seen',
                  titanId,
                  taskId: card.id,
                  error,
                }))
              }}
              close={() => setOpenDrawing(null)}
            />
          )}
        >
          {cardShell({ floating: true })}
        </FloatingCard>
      )}
    </ProfileSurface>
  )
})
