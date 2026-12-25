import { log } from '#web-app/log.ts'
import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { forgetSessionView, useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from './task-view.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { ProfileSurface } from '#web-app/profile-surface.tsx'
import { FloatingCard } from './floating-cards.tsx'
import { useTaskChatOnly } from './presentation.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { TaskCardDrag, TaskDragHandle } from './card-drag.tsx'
import { CardSummary, TaskLabels, cardTint } from './card-summary.tsx'
import { AgentDetails } from '#web-agents/agent-details.tsx'
import { memo, useCallback, useMemo, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ReminderEditor, ReminderLabel, type ReminderDraft } from './reminder.tsx'
import type { SentPlace } from '#titan/comment-message.ts'
import type { Card as CardData, SavedLabelColor } from '#tasks/model.ts'
import { OwnTask } from './task-reference.tsx'
import { shortModel } from '#web-accounts/model-chip.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { CardTitle } from './card-title.tsx'
import { CardShell, CardContent, CardHeading, CardPanel, CardSection } from './card-shell.tsx'
import { TaskEditor, type TaskDraft } from './task-editor.tsx'
import type { ObservedStatus } from './observed-status.ts'
import { clickTogglesCard } from './card-click.ts'
import type { Command } from '#web-connection/connection.ts'
import { cardState } from './view.ts'
import { savedWorkNote } from '#projects/model.ts'
import { currentState, neverStarted } from '#tasks/card-status.ts'
import { waitingCardInput } from '#workers/model.ts'
import { useCardAgent } from '#web-agents/card-agent.tsx'
import { sendChatMessage } from '#web-chat/chat-send.ts'
import { Tabs, panelId, tabId } from '#web-shared/ui/tabs.tsx'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { harnessName } from '#web-agents/view.ts'

import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { Icon } from '#web-shared/icons.tsx'
import { relativeTime } from './brief.ts'
import { CardLinks } from './card-links.tsx'
import { DrawingTile } from '#web-drawings/drawing-tile.tsx'
import { DrawingView } from '#web-drawings/drawing-view.tsx'
import { drawingShown, useOpenDrawing } from '#web-drawings/open-drawing.ts'
import { ShowPlaceContext } from '#web-drawings/show-place.ts'
import { useDrawingAddresses } from '#web-drawings/use-addresses.ts'
import { TaskTotals } from './task-totals.tsx'
import { KeptCopy, SavedWork } from './kept-copy.tsx'
import { CardState } from './card-state.tsx'
import { ACTIONS_TRIGGER, HoverActions } from '#web-shared/ui/hover-actions.tsx'
import type { CurrentAction } from '#titan/calls.ts'
import type { DoneAfterHours } from '#settings/model.ts'

const STATE_SOURCE = {
  reminder: 'Scheduled reminder',
  review: 'Pull request update',
  note: "Worker's status note",
}

const FLOATING_SHELL = 'h-full max-phone:rounded-none max-phone:border-0 max-phone:pt-screen-card-top max-phone:pb-screen-card-bottom'
const FLOATING_SOURCE = 'border-gold-line!'
const CHAT_ONLY_LAYOUT = 'grid-cols-1 grid-rows-1 [&>.task-chat]:border-l-0'
const STACKED_DETAILS_AND_CHAT = 'grid-rows-2 gap-y-0 [&>.card-details]:mb-2 [&>.task-chat]:border-t [&>.task-chat]:border-l-0 [&>.task-chat]:pt-2'
const SIDE_BY_SIDE_DETAILS_AND_CHAT = '@task-details/task:grid-cols-2 @task-details/task:grid-rows-1 @task-details/task:[&>.card-details]:mb-0 @task-details/task:[&>.task-chat]:border-t-0 @task-details/task:[&>.task-chat]:border-l @task-details/task:[&>.task-chat]:pt-0'
const DETAILS_AND_CHAT_LAYOUT = `grid-cols-1 ${STACKED_DETAILS_AND_CHAT} ${SIDE_BY_SIDE_DETAILS_AND_CHAT}`
const DETAILS_ONLY_LAYOUT = 'grid-cols-1 grid-rows-1 [&>.task-chat]:hidden'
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
          sendChatMessage({
            command,
            card: card.id,
            text: card.brief?.trim() || card.title,
            id: `${card.id}:start`,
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
  phoneTabs,
}: {
  chatOnly: boolean
  phoneTabs: boolean
}) => {
  if (chatOnly) {
    return CHAT_ONLY_LAYOUT
  }

  return phoneTabs ? DETAILS_ONLY_LAYOUT : DETAILS_AND_CHAT_LAYOUT
}

function CardText({
  card,
  text,
}: {
  card: CardData
  text: string
}) {
  return <OwnTask.Provider value={card.id}><RichText text={text} /></OwnTask.Provider>
}

function startedText({ card }: { card: CardData }): string {
  const {
    model = card.settings?.model,
    effort = card.settings?.effort,
    account = card.agent?.account,
  } = card.launch?.record ?? {}
  const shown = model && shortModel({ model }).replace(
    /^[a-z]+$/,
    name => name.charAt(0).toUpperCase() + name.slice(1),
  )

  return [
    `Started${account ? ` on ${account}` : ''}${shown ? ` with ${shown}` : ''}`,
    effort && `effort ${effort}`,
  ].filter(Boolean).join(', ')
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
  onEdit,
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
  onEdit(): void
  recoverSelection({ id }: { id: string }): void
  tabIndex: number
  command: Command
  connected: boolean
  children?: ReactNode
}) {
  const inlineElement = useRef<HTMLElement>(null)
  const floatElement = useRef<HTMLElement>(null)
  const [
    editing,
    setEditing,
  ] = useSessionView<{
    version: number
    draft?: TaskDraft
  } | null>({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'editing',
    }),
    initial: null,
  })
  const [
    ,, editVersion,
  ] = useSessionView({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'editVersion',
    }),
    initial: 0,
  })
  // A refused save reopens the editor from an older render, so it reads selection here.
  const isSelected = useRef(selected)
  isSelected.current = selected
  const refocusTitle = useRef(false)
  useEffect(
    () => {
      if (!editing && refocusTitle.current) {
        refocusTitle.current = false
        element.current?.querySelector<HTMLElement>('.card-open')?.focus({ preventScroll: true })
      }
    },
    [editing],
  )

  const edit = ({ draft }: { draft?: TaskDraft } = {}) => {
    onEdit()
    setTab('context')

    forgetSessionView({
      key: taskViewKey({
        titanId,
        id: card.id,
        field: 'editor.title',
      }),
    })
    forgetSessionView({
      key: taskViewKey({
        titanId,
        id: card.id,
        field: 'editor.brief',
      }),
    })
    const version = editVersion.snapshot() + 1
    editVersion.set(version)
    setEditing({
      version,
      draft,
    })

    if (!isSelected.current) {
      void open({
        id: card.id,
        focusPanel: false,
      })
    }
  }

  const element = selected ? floatElement : inlineElement
  const {
    chatOnly: prefersChatOnly,
    toggleChatOnly,
  } = useTaskChatOnly()
  const phoneTabs = phoneLayout({ width: useWorkspaceViewport().width }) && selected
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
    setChatOverDrawing,
  ] = useState(false)
  const wasSelected = useRef(selected)
  useEffect(
    () => {
      if (wasSelected.current && !selected) {
        setOpenDrawing(null)
      }

      wasSelected.current = selected
    },
    [selected],
  )
  const drawing = selected ? drawingShown({
    open: openDrawing,
    card,
  }) : undefined
  // KEEP: Opened by name from here on, so it stays open once this look has made it old news.
  const asked = selected && openDrawing !== null && openDrawing.name !== drawing?.name
  useEffect(
    () => {
      if (asked) {
        setOpenDrawing(drawing ? { name: drawing.name } : null)
      }
    },
    [asked],
  )
  const showPlace = useCallback(
    ({ place }: { place: SentPlace }) => {
      const marked = card.drawings?.find(({
        title,
        versions,
      }) => title === place.title && versions.some(({ number }) => number === place.version))

      if (!marked || !place.selector) {
        notify({ text: 'This place is no longer on the card’s drawings' })

        return
      }

      setChatOverDrawing(false)
      setOpenDrawing({
        name: marked.name,
        version: marked.versions.at(-1)?.number === place.version ? undefined : place.version,
        place: {
          selector: place.selector,
          at: performance.now(),
        },
      })
    },
    [
      card.drawings,
      notify,
      setOpenDrawing,
    ],
  )
  const drawingAddress = useDrawingAddresses({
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
  const chatOnly = !editing && (!!drawing || (phoneTabs ? chatTab : prefersChatOnly))
  const openLayout = cardLayout({
    chatOnly,
    phoneTabs,
  })
  const [
    reminding,
    setReminding,
  ] = useSessionView<{
    version: number
    draft?: ReminderDraft
  } | null>({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'reminding',
    }),
    initial: null,
  })
  const [
    ,, reminderVersion,
  ] = useSessionView({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'reminderVersion',
    }),
    initial: 0,
  })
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
      colors={labelColors}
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
        colors={labelColors}
        progress={progress}
        hasChildren={hasChildren}
        childrenOpen={childrenOpen}
        toggleChildren={toggleChildren}
        expanded={selected}
        open={summaryActions.open}
        agentDetails={card.agent ? <AgentDetails card={card} command={command} /> : undefined}
        editing={!!editing && !selected}
        tabIndex={tabIndex}
      />
    ),
    [
      card,
      status,
      now,
      labelColors,
      progress,
      hasChildren,
      childrenOpen,
      toggleChildren,
      summaryActions,
      command,
      editing,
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
    'aria-label': editing && id === CONTEXT_TAB.id ? CONTEXT_TAB.label : undefined,
    'aria-labelledby': editing ? undefined : tabId({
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
      close: () => void open({ id: card.id }),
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
      edit: () => edit(),
      remind: () => {
        forgetSessionView({
          key: taskViewKey({
            titanId,
            id: card.id,
            field: 'reminder.when',
          }),
        })
        const version = reminderVersion.snapshot() + 1
        reminderVersion.set(version)
        setReminding({ version })
      },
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
  const hoverActions = useMemo(
    () => (
      <HoverActions anchor={element}>
        {!selected && (
          <TaskDragHandle
            className="max-phone:hidden"
            label={`Move ${card.title}`}
            disabled={!connected}
            icon="grip"
            size="compact"
          />
        )}
        {savedForStart && !card.pause ? (
          <StartTip
            card={card}
            command={command}
            connected={connected}
            notify={notify}
          />
        ) : (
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
        <Tooltip content="Edit task">
          <IconButton
            label="Edit task"
            disabled={!connected || !!editing}
            onClick={menuActions.edit}
            icon="edit"
            size="compact"
          />
        </Tooltip>
        <Tooltip content="Remind">
          <IconButton
            label="Remind"
            disabled={!connected}
            onClick={menuActions.remind}
            icon="remind"
            size="compact"
          />
        </Tooltip>
        <Tooltip content="Hide">
          <IconButton
            label="Hide"
            disabled={!connected}
            onClick={menuActions.hide}
            icon="hide"
            size="compact"
          />
        </Tooltip>
      </HoverActions>
    ),
    [
      element,
      card,
      savedForStart,
      command,
      notify,
      selected,
      connected,
      canStop,
      editing,
      menuActions,
    ],
  )

  const savedWork = savedWorkNote({ copy: card.copy })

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
        draggable: !connected || !!reminding || !!editing,
        droppable: !connected,
      }}
      floating={floating}
      layout={false}
      className={`@container/task ${floating ? FLOATING_SHELL : ''} ${selected && !floating ? FLOATING_SOURCE : ''}`}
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
      data-sort-disabled={!connected || !!reminding || !!editing}
      data-parent={card.parentId}
      data-has-children={hasChildren}

    >
      <CardContent>
        <header
          data-card-header
          className={floating ? 'flex shrink-0 flex-col gap-1.5' : 'contents'}
        >
          {!floating && closedSummary}
          {!floating && !editing && savedForStart && card.brief?.trim() && <p className="line-clamp-3 text-meta whitespace-pre-line text-muted">{card.brief}</p>}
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
                {!editing && (
                  <CardTitle
                    title={card.title}
                    expanded={selected}
                    open={summaryActions.open}
                    aria-controls={panelId({
                      prefix: tabsId,
                      id: 'context',
                    })}
                    data-card={card.id}
                    tabIndex={tabIndex}
                  />
                )}
              </CardHeading>
            </>
          )}
          {floating && (
            <div className={`flex min-w-0 items-center justify-between gap-2 ${drawing ? 'hidden' : ''}`}>
              {!drawing && (phoneTabs || !chatOnly) && !editing && (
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
                {!phoneTabs && !drawing && (
                  <IconButton
                    icon={chatOnly ? 'summary_show' : 'summary_hide'}
                    label={chatOnly ? 'Show task summary' : 'Focus on chat'}
                    aria-pressed={chatOnly}
                    disabled={!!editing}
                    onClick={toggleChatOnly}
                  />
                )}
                {!drawing && (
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
          <div className={`card-open-content grid min-h-0 flex-1 gap-3.5 pt-1.5 ${openLayout}`}>
            <div hidden={chatOnly} className="card-details flex min-h-0 min-w-0 flex-col gap-2 overflow-auto [&[hidden]]:hidden">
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
                {editing && (
                  <TaskEditor
                    titanId={titanId}
                    key={editing.version}
                    version={editing.version}
                    card={card}
                    draft={editing.draft}
                    command={command}
                    notify={notify}
                    close={() => {
                      refocusTitle.current = true
                      setEditing(null)
                    }}
                    failed={({
                      draft,
                      error,
                    }) => {
                      if (editVersion.snapshot() === editing.version) {
                        edit({ draft })
                      }

                      notify({ text: error.message })
                    }}
                  />
                )}
                <TaskTotals card={card} now={now} />
                {!!card.drawings?.length && (
                  <CardSection heading={card.drawings.length === 1 ? 'Drawing' : 'Drawings'}>
                    {card.drawings.map(shown => (
                      <DrawingTile
                        key={shown.name}
                        drawing={shown}
                        address={drawing ? undefined : drawingAddress({
                          name: shown.name,
                          version: shown.versions.length,
                        })}
                        now={now}
                        open={() => setOpenDrawing({ name: shown.name })}
                      />
                    ))}
                  </CardSection>
                )}
                <CardLinks links={card.links} expanded />
                {!editing && card.brief?.trim() && <CardSection heading="Description"><CardText card={card} text={card.brief} /></CardSection>}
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
                <ReminderLabel card={card} />
              </CardPanel>
              <CardPanel ref={activityScroll.ref} {...panel({ id: 'activity' })}>
                {showsActivity && (
                  <>
                    {!!card.ask?.length && (
                      <CardSection heading="Your words">
                        {card.ask.map(entry => (
                          <div key={`${entry.at}-${entry.message ?? ''}`} className="card-owner-words [&+&]:mt-1.5">
                            <CardText card={card} text={entry.text} />
                            <p className="muted small">{relativeTime({
                              at: entry.at,
                              now,
                            })}
                            </p>
                          </div>
                        ))}
                      </CardSection>
                    )}
                    {card.launch && <p className="muted small">{startedText({ card })}</p>}
                    {children}
                  </>
                )}
              </CardPanel>
            </div>
            <ShowPlaceContext value={showPlace}>{chat}</ShowPlaceContext>
          </div>
        )}
        {reminding && floating === selected && (
          <ReminderEditor
            titanId={titanId}
            card={card}
            version={reminding.version}
            command={command}
            connected={connected}
            draft={reminding.draft}
            close={() => setReminding(null)}
            submitted={() => {
              setReminding(null)

              if (selected) {
                setTab('context')
              }
            }}
            recover={({ draft }) => {
              if (reminderVersion.snapshot() === reminding.version) {
                setReminding({
                  ...reminding,
                  draft,
                })
              }

              notify({ text: draft.error })
            }}
          />
        )}
      </CardContent>
      {floating && drawing && phoneTabs && (
        <IconButton
          icon="close"
          label="Close chat"
          className="absolute top-1.5 right-1.5 z-2"
          onClick={() => setChatOverDrawing(false)}
        />
      )}
      {floating === selected && !drawing && (
        <>
          <span className={`card-actions-trigger absolute top-1.5 right-1.5 z-2 hidden bg-card-fill touch:flex ${floating ? 'max-phone:top-screen-card-actions' : ''}`}>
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
          chatShown={chatOverDrawing}
          drawing={drawing && (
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
              showChat={() => setChatOverDrawing(true)}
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
