import { HypnosSummary } from '#web-hypnos/summary.tsx'
import { summaryTarget } from '#web-hypnos/summary-reference.ts'
import { DrawingNotes } from '#web-drawings/drawing-notes.tsx'
import { useHypnosView } from '#web-hypnos/view.tsx'
import { SkyScene } from '#web-hypnos/sky-scene.tsx'
import { SkyComposer } from '#web-hypnos/sky-composer.tsx'
import { FirstStart } from '#web-setup/first-start.tsx'
import { liveStatusLabel, observedStatus } from '#web-tasks/observed-status.ts'
import type { PendingTurn } from '#web-agents/pending-turns.ts'
import { useDraftSnapshot, type ChatDrafts } from './chat-drafts.ts'
import type { TitanState } from '#store/model.ts'
import type { CurrentAction } from '#chat/calls.ts'
import type { TitanChatQueue } from '#messages/chat-queue.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import type { TitanQueue } from '#titan/wakes.ts'
import type { ViewPreferences } from '#preferences/model.ts'
import { traces } from '#preferences/view.ts'
import type { Command } from '#web-connection/connection.ts'
import { firstTextShown, forgetSend, markSend } from '#web-app/log.ts'
import { WidthLine } from '#web-preferences/width-line.tsx'
import { TaskReferencesProvider } from '#web-tasks/task-reference.tsx'
import { useTaskReferences } from '#web-tasks/task-references.ts'
import { UpgradeRow } from '#web-upgrade/upgrade-row.tsx'
import { restartNowCommand } from '#upgrade/model.ts'
import { CompactionRow,CompactionRun } from '#web-agents/compaction.tsx'
import { DispatchProposals } from '#web-accounts/dispatch-proposals.tsx'
import { UsageRing } from '#web-accounts/usage-ring.tsx'
import { memo,useEffect,useLayoutEffect,useRef,useState,useMemo } from 'react'
import { ActionBubble } from './action-bubble.tsx'
import { compactionRuns,titanDown,noticesInTimeline,quoteInto,withTimedRows } from './chat.ts'
import { useChatScroll } from './chat-scroll.ts'
import { useChatThread } from './chat-thread.ts'
import { CHAT_FRAME } from './chat-view.tsx'
import { ChatConversation } from './conversation-view.tsx'
import { repliesQueued } from './chat-send.ts'
import { ComposerQueue, QUEUE_UNAVAILABLE } from './composer-queue.tsx'
import { QueueKeysHint } from './queue-keys-hint.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { useComposerSources } from './composer-sources.tsx'
import { Composer } from './composer.tsx'
import { TitanAgent } from '#web-titan/titan-agent.tsx'
import { TitanHead } from '#web-titan/titan-head.tsx'
import { type TitanIdentity } from '#web-titan/titan-title.tsx'
import { useTraceReader } from './trace-texts.ts'
import { type ChatEntry } from './messages.tsx'
import { useOthrysLookup } from './othrys-action.ts'
import { useMessageDelivery } from './message-delivery.ts'
import { Running } from './running-indicator.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'

// What the chat shows until the server's first queue arrives.
const EMPTY_CHAT_QUEUE: TitanChatQueue = {
  compacting: undefined,
  upgrades: [],
  held: [],
  compactOperations: [],
  shownUpgrades: [],
  upgrading: false,
  holding: false,
  upgradeRunning: false,
  compactInputs: [],
  working: false,
  through: 0,
  started: [],
  queued: [],
}

export const TitanChat = memo(function TitanChat({
  titanId,
  storageIdentity,
  state,
  command,
  connected,
  notify,
  view,
  save,
  drafts,
  liveThread: page,
  queue,
  identity,
  editTitan,
  projectRequest,
  projectRequested,
  hasProject,
  openTask,
  showChat,
  action,
  taskActions,
  pendingTurn,
}: {
  titanId: string
  storageIdentity: string
  // The Titan's name and icon for the header, and the names of the owner's other Titans.
  identity?: {
    name: string
    icon?: string
    taken: string[]
  }
  editTitan?({
    name,
    icon,
  }: TitanIdentity): void
  projectRequest?: boolean
  projectRequested?(): void
  hasProject: boolean
  action?: CurrentAction
  pendingTurn?: PendingTurn
  taskActions?: Record<string, CurrentAction>
  liveThread: ThreadPage | null
  queue: TitanQueue
  state: TitanState
  command: Command
  connected: boolean
  openTask({ id }: { id: string }): void
  showChat(): void
  notify({ text }: { text: string }): void
  view: ViewPreferences
  save({ patch }: { patch: unknown }): Promise<boolean>
  drafts: ChatDrafts
}) {
  const hypnos = useHypnosView()
  const showingHypnos = hypnos.shown && hypnos.titanId === titanId
  const skyShown = showingHypnos && !hypnos.summary
  const summaryShown = showingHypnos && !!hypnos.summary
  const [
    focusComment,
    setFocusComment,
  ] = useState<string>()
  const {
    comments,
  } = useDraftSnapshot({ drafts })
  const { setDraft } = drafts
  const scroll = useChatScroll()
  const [isNewHome] = useState(!hasProject)

  const focusComposer = () => scroll.scroller.current?.closest('.titan-chat')
    ?.querySelector<HTMLElement>('.composer .composer-text')
    ?.focus()

  useEffect(
    () => {
      if (new URLSearchParams(location.search).has('new-chat')) {
        focusComposer()
        const url = new URL(location.href)
        url.searchParams.delete('new-chat'); history.replaceState(
          null,
          '',
          url,
        )
      }
    },
    [],
  )
  const [
    width,
    setWidth,
  ] = useState<number | null>(null)
  const previousEntries = useRef<ChatEntry[]>([])
  const streamingAtSend = useRef(new Set<string>())
  const lastSend = useRef<string>(undefined), sendTurnWorked = useRef(false)
  const config = titanConfig({ state }), card = state.cards[TITAN_CARD]
  const { catalog } = useComposerSources()
  const thread = useChatThread({
    card: TITAN_CARD,
    session: card?.agent?.sessionId,
    page,
    command,
    connected: connected && !!card,
    scroll,
  })
  const chatQueue = queue.chat ?? EMPTY_CHAT_QUEUE
  const delivery = useMessageDelivery({
    titanId,
    storageIdentity,
    card: TITAN_CARD,
    entries: page?.conversation?.entries,
    queued: new Set(chatQueue.queued.map(message => message.id)),
    connected,
    command,
  })
  const {
    compacting,
    compactOperations,
    shownUpgrades,
    upgradeRunning,
    working,
  } = chatQueue
  const inFlight = delivery.pending.filter(item => item.unsent === undefined)

  // Stops Titan's turn, its compaction or the upgrade running in their place.
  const stop = async () => {
    try {
      await command({
        name: 'titan',
        args: ['stop'],
      })
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  const olderCursor = page?.older
  const conversation = page?.conversation
  const chat = {
    entries: delivery.entries,
    folds: new Map(Object.entries(conversation?.folds ?? {})),
    timings: new Map(Object.entries(conversation?.timings ?? {})),
    trailing: new Map(Object.entries(conversation?.trailing ?? {})),
  }
  const inline = new Map<string, React.ReactNode>()

  const loadedCompactions = noticesInTimeline({
    notices: compactOperations,
    at: ({ notice }) => notice.startedAt,
    rows: chat.entries,
    older: olderCursor !== undefined,
  })
  const compactionUnits = compactionRuns({
    operations: loadedCompactions,
    rows: chat.entries,
  })

  const compactionId = ({ unit }: { unit: typeof compactionUnits[number] }) =>
    `${unit.length > 1 ? 'compact-run' : 'compact'}:${unit[0]!.id}`

  for (const unit of compactionUnits) {
    const first = unit[0]!
    inline.set(
      compactionId({ unit }),
      unit.length > 1 ? <CompactionRun key={first.id} operations={unit} />
        : <CompactionRow key={first.id} operation={first} />,
    )
  }

  const loadedUpgrades = noticesInTimeline({
    notices: shownUpgrades,
    at: ({ notice }) => notice.startedAt ?? notice.queuedAt,
    rows: chat.entries,
    older: olderCursor !== undefined,
  })

  for (const operation of loadedUpgrades) {
    inline.set(
      `upgrade:${operation.id}`,
      <UpgradeRow
        key={operation.id}
        operation={operation}
        askTitan={setDraft}
        stop={stop}
        restartNow={async () => {
          try {
            await command(restartNowCommand({ id: operation.id }))
          } catch (error) {
            notify({ text: (error as Error).message })
          }
        }}
      />,
    )
  }

  const listed: ChatEntry[] = withTimedRows({
    rows: chat.entries,
    timed: [
      ...compactionUnits.map(unit => ({
        id: compactionId({ unit }),
        kind: 'message' as const,
        role: 'Othrys',
        text: '',
        at: unit[0]!.startedAt,
      })),
      ...loadedUpgrades.map(operation => ({
        id: `upgrade:${operation.id}`,
        kind: 'message' as const,
        role: 'Othrys',
        text: '',
        at: operation.startedAt ?? operation.queuedAt,
      })),
      ...delivery.pending,
    ],
  })
  const entries = listed
  previousEntries.current = entries
  // The reply to the owner's last send is the first text that streams once the send's own turn started, and was not
  // already streaming when it was sent.
  const sendTurn = lastSend.current !== undefined && chatQueue.started.includes(lastSend.current)
  const newReply = sendTurn && entries.some(entry => entry.streaming && entry.text
    && !streamingAtSend.current.has(entry.id))
  useLayoutEffect(() => {
    if (newReply) {
      firstTextShown({ titanId })
      lastSend.current = undefined
    } else if (sendTurn && chatQueue.working) {
      sendTurnWorked.current = true
    } else if (sendTurn && sendTurnWorked.current) {
      // The send's turn ended without streamed text, such as a turn that only ran tools.
      forgetSend({ titanId })
      lastSend.current = undefined
    }
  })
  useEffect(
    () => () => forgetSend({ titanId }),
    [titanId],
  )

  const status = observedStatus({
    card,
    state,
    action,
    pending: pendingTurn,
  })
  const running = status.kind === 'working'
  const lookup = useOthrysLookup({ state })
  const readTraces = useTraceReader({
    card: TITAN_CARD,
    command,
  })
  const since = running ? card?.workingSince ?? inFlight.at(-1)?.at ?? null : null

  const deliver: Command = async ({
    name,
    args,
    onChecking,
  }) => {
    if (name !== 'reply') {
      return command({
        name,
        args,
        onChecking,
      })
    }

    if (summaryShown) {
      showChat()
    }

    const id = args[2] ?? crypto.randomUUID()
    const queued = repliesQueued({ args })

    if (!queued) {
      scroll.toEnd()
      streamingAtSend.current = new Set(previousEntries.current.filter(entry => entry.streaming)
        .map(entry => entry.id))
      lastSend.current = id
      sendTurnWorked.current = false
      markSend({ titanId })
    }

    const result = await delivery.send({
      id,
      text: args[1] ?? '',
      queue: queued,
    })

    if (!result) {
      forgetSend({ titanId })
    }

    return result ?? {}
  }

  const retry = ({
    id,
    reference,
    text,
  }: ChatEntry) => {
    deliver({
      name: 'reply',
      args: [
        TITAN_CARD,
        text,
        reference ?? id,
      ],
    }).catch((error: Error) => notify({ text: error.message }))
  }

  const route: ThreadPage = {
    ...page,
    card: TITAN_CARD,
    entries,
    route: true,
    watching: 'unknown',
  }
  const references = useTaskReferences({
    state,
    actions: taskActions,
    connected,
  })
  const othrysRuns = !card?.agent || card.agent.host === 'othrys'
  const canStop = ((working || compacting) && card?.agent?.host === 'othrys') || upgradeRunning
  const touch = useTouch()
  const composerQueue = othrysRuns ? {
    list: (
      <ComposerQueue
        card={TITAN_CARD}
        messages={chatQueue.queued}
        held={state.messageQueue?.held?.reason}
        drafts={drafts}
        command={command}
        notify={notify}
      />
    ),
  } : { unavailable: QUEUE_UNAVAILABLE }
  const down = titanDown({ status: state.titanStatus })
  const showsTools = traces({
    view,
    card: TITAN_CARD,
  }).tools
  const statusLine = (card || pendingTurn) && !compacting ? (
    <TaskReferencesProvider references={references} openTask={openTask}>
      <Running
        since={since}
        running={running}
        label={liveStatusLabel({ status })}
        status={status}
        statusName="Titan status"
        reading={queue.reading}
        waiting={queue.waiting}
        state={state}
        aside={running && othrysRuns && !touch && <QueueKeysHint />}
      >
        {running && (view.focusMode || showsTools) && (
          <ActionBubble
            action={action}
            since={since}
            lookup={lookup}
            titleOnly={view.focusMode}
          />
        )}
      </Running>
    </TaskReferencesProvider>
  ) : null

  const place = useMemo(
    () => ({ titanId }),
    [titanId],
  )
  const growth = width === null ? 'grow' : 'grow-0'
  const sharedMessages = {
    lookup,
    notify,
    taskReferences: references,
    comments,
    drafts,
    quote: ({ text }: { text: string }) => setDraft({
      text: quoteInto({
        draft: drafts.read().text,
        text,
      }),
    }),
  }

  return (
    <aside
      className={`titan-chat relative flex min-h-0 flex-col overflow-visible max-phone:w-screen! max-phone:basis-auto! ${growth} ${CHAT_FRAME}`}
      data-hypnos-chat={skyShown || undefined}
      data-hypnos-summary={summaryShown || undefined}
      aria-label="Titan’s chat"
      style={runtimeStyle({
        width: width ?? view.titanWidth,
        flexBasis: width ?? view.titanWidth,
      })}
    >
      {skyShown && (
        <SkyScene
          appearance={hypnos.appearance}
          since={hypnos.since}
          timeZone={hypnos.timeZone}
          tasks={hypnos.tasks}
          returning={hypnos.returning}
          returnFromAway={() => hypnos.switchMode({ enabled: false })}
          openSummary={() => hypnos.openSummary({ titanId })}
          openTask={hypnos.openTask}
          openRules={() => hypnos.openRules({ titanId })}
        />
      )}
      {summaryShown && (
        <HypnosSummary
          place={place}
          connected={connected}
          command={command}
          readTraces={readTraces}
          focusComment={focusComment}
          clearFocus={() => setFocusComment(undefined)}
          showChat={showChat}
          messages={{
            ...sharedMessages,
            assistantLabel: identity?.name || config.name || 'Titan',
          }}
        />
      )}
      <div className="hypnos-conversation" hidden={showingHypnos}>
        {down && (
          <TitanHead
            name={identity?.name ?? config.name}
            icon={identity?.icon}
            taken={identity?.taken ?? []}
            editTitan={editTitan}
            connected={connected}
          >
            <span className="titan-status ml-auto shrink-0 font-sans text-meta leading-browser font-normal tracking-normal text-red not-italic" role="status">{down}</span>
          </TitanHead>
        )}
        <ChatConversation
          place={place}
          connected={connected}
          command={command}
          readTraces={readTraces}
          title="Titan"
          scroll={scroll}
          older={thread.older}
          loadingEarlier={thread.loadingEarlier}
          error={thread.error}
          status={statusLine}
          messages={{
            notes: page?.notes,
            catalog,
            labelColors: state.labelColors,
            folds: chat.folds,
            trailing: chat.trailing,
            timings: chat.timings,
            inline,
            entries,
            ...sharedMessages,
            assistantLabel: 'Titan',
            openTask,
            toolDetails: view.toolDetails,
            thinkingDetails: view.thinkingDetails,
            retry,
            removeMessage: ({ entry }) => delivery.remove({
              entry,
              drafts,
            }).catch(error => notify({ text: (error as Error).message })),
          }}
          empty={{
            text: 'What are we working on?',
            content: isNewHome && (
              <FirstStart
                hasProject={hasProject}
                command={command}
                connected={connected}
                notify={notify}
                ready={focusComposer}
              />
            ),
          }}
        >
          <DispatchProposals
            state={state}
            command={command}
            connected={connected}
            notify={notify}
          />
        </ChatConversation>
      </div>
      <SkyComposer
        active={skyShown}
        titan={identity?.name ?? config.name}
        notes={<DrawingNotes drafts={drafts} />}
      >
        {({ close }) => (
          <Composer
            close={close}
            placeholder={state.pause ? 'Message Titan to resume work' : undefined}
            showFocusShortcut
            titanId={titanId}
            storageIdentity={storageIdentity}
            loadComment={async ({ comment }) => {
              const target = summaryTarget(comment)

              if (target) {
                setFocusComment(comment.id)
                hypnos.openSummary({
                  titanId,
                  period: target.period,
                })

                return 'handled' as const
              }

              if (showingHypnos) {
                showChat()
              }

              await thread.loadComment({ comment })
            }}
            compacting={Boolean(compacting)}
            card={TITAN_CARD}
            title="Titan"
            drafts={drafts}
            thread={route}
            command={deliver}
            notify={notify}
            projectRequest={projectRequest}
            projectRequested={projectRequested}
            stop={canStop ? stop : undefined}
            queue={composerQueue}
            meter={<UsageRing card={card} command={command} connected={connected} />}
            settings={(
              <TitanAgent
                state={state}
                command={command}
                connected={connected}
                notify={notify}
              />
            )}
          />
        )}
      </SkyComposer>
      {!showingHypnos && (
        <WidthLine
          label="Resize Titan panel"
          field="titanWidth"
          view={view}
          save={save}
          preview={({ value }) => setWidth(value)}
        />
      )}
    </aside>
  )
})
