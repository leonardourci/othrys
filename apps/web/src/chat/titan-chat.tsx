import { FirstStart } from '#web-setup/first-start.tsx'
import { liveStatusLabel, observedStatus } from '#web-tasks/observed-status.ts'
import type { PendingTurn } from '#web-agents/pending-turns.ts'
import { kept } from '#web-shared/stable.ts'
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
import { ChatCommandContext } from './chat-document.tsx'
import { ChatConnectedContext, ChatPlaceContext } from './home-route.ts'
import { TaskReferencesProvider } from '#web-tasks/task-reference.tsx'
import { useTaskReferences } from '#web-tasks/task-references.ts'
import { UpgradeRow } from '#web-upgrade/upgrade-row.tsx'
import { restartNowCommand } from '#upgrade/model.ts'
import { CompactionRow,CompactionRun } from '#web-agents/compaction.tsx'
import { DispatchProposals } from '#web-accounts/dispatch-proposals.tsx'
import { UsageRing } from '#web-accounts/usage-ring.tsx'
import { memo,useCallback,useEffect,useLayoutEffect,useRef,useState,useMemo } from 'react'
import { ActionBubble } from './action-bubble.tsx'
import { compactionRuns,titanDown,noticesInTimeline,quoteInto,withTimedRows } from './chat.ts'
import { useChatScroll } from './chat-scroll.ts'
import { useChatThread } from './chat-thread.ts'
import { CHAT_FRAME, Chat } from './chat-view.tsx'
import { repliesQueued, sendChatMessage } from './chat-send.ts'
import { ComposerQueue, QUEUE_UNAVAILABLE, waitsInQueue } from './composer-queue.tsx'
import { QueueKeysHint } from './queue-keys-hint.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { useComposerSources } from './composer-sources.tsx'
import { Composer } from './composer.tsx'
import { TitanAgent } from '#web-titan/titan-agent.tsx'
import { TitanHead } from '#web-titan/titan-head.tsx'
import { type TitanIdentity } from '#web-titan/titan-title.tsx'
import { TraceTexts, useTraceReader } from './trace-texts.ts'
import { Messages,type ChatEntry } from './messages.tsx'
import { useOthrysLookup } from './othrys-action.ts'
import { TITAN_SEND_SETTLED,readUnsent,saveUnsent } from './outbox.ts'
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

// Sends the server has not recorded yet; a confirmed one waits for its message to arrive.
interface Sending {
  id: string
  text: string
  at: string
  confirmed: boolean
  // Why the send failed; the message stays, marked not sent, until a retry.
  failed?: string
  queued?: boolean
}

const withFailure = ({
  items,
  id,
  failed,
}: {
  items: Sending[]
  id: string
  failed?: string
}) => items.map(item => item.id === id ? {
  ...item,
  failed,
} : item)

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
  // Some Titan of this home has a project.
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
  notify({ text }: { text: string }): void
  view: ViewPreferences
  save({ patch }: { patch: unknown }): Promise<boolean>
  drafts: ChatDrafts
}) {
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
  const [
    sending,
    setSending,
  ] = useState<Sending[]>(() => readUnsent({
    key: titanId,
    titanId: storageIdentity,
  }).map(item => ({
    ...item,
    confirmed: false,
  })))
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
  const pending = sending.filter(item => {
    return !page?.conversation?.entries.some(entry =>
      entry.reference === item.id || entry.id === item.id)
  })
  const {
    compacting,
    compactOperations,
    shownUpgrades,
    upgradeRunning,
    working,
  } = chatQueue
  const inFlight = pending.filter(item => item.failed === undefined)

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

  useEffect(
    () => {
      const refresh = ({
        id,
        refusal,
      }: {
        id?: string
        refusal?: string
      } = {}) => {
        const saved = readUnsent({
          key: titanId,
          titanId: storageIdentity,
        })
        const refused = new Map(saved.map(item => [
          item.id,
          item,
        ]))
        setSending(current => {
          const next = current.map(item => {
            const saved = refused.get(item.id)
            refused.delete(item.id)

            if (id === item.id && refusal === undefined) {
              return {
                ...item,
                confirmed: true,
                failed: undefined,
              }
            }

            return saved ? {
              ...item,
              confirmed: false,
              failed: saved.failed,
            } : item
          })
          next.push(...[...refused.values()].map(item => ({
            ...item,
            confirmed: false,
          })))

          return kept({
            previous: current,
            next,
          })
        })
      }

      const settled = (event: Event) => {
        if (event instanceof CustomEvent && event.detail.titanId === titanId) {
          refresh(event.detail)
        }
      }

      refresh()
      window.addEventListener(
        TITAN_SEND_SETTLED,
        settled,
      )

      return () => window.removeEventListener(
        TITAN_SEND_SETTLED,
        settled,
      )
    },
    [
      titanId,
      storageIdentity,
    ],
  )

  const unsent = sending.flatMap(({
    id,
    text,
    at,
    failed,
  }) => failed === undefined ? [] : [
    {
      id,
      text,
      at,
      failed,
    },
  ])
  const unsentKey = JSON.stringify(unsent)
  // A refused message outlives a reload or a Titan switch, until a retry sends it.
  useEffect(
    () => saveUnsent({
      key: titanId,
      titanId: storageIdentity,
      items: unsent,
    }),
    [
      titanId,
      storageIdentity,
      unsentKey,
    ],
  )

  useEffect(
    () => {
      if (pending.length < sending.length) {
        setSending(pending)
      }
    },
    [
      pending.length,
      sending.length,
    ],
  )
  const olderCursor = page?.older
  const conversation = page?.conversation
  const queuedIds = new Set(chatQueue.queued.map(message => message.id))
  const shownEntries = (conversation?.entries ?? []).filter(entry => !entry.removed
    && !waitsInQueue({
      entry,
      queued: queuedIds,
    }))
  const chat = {
    entries: shownEntries.map<ChatEntry>(entry => ({
      ...entry,
      unsent: entry.receipt === 'failed' && entry.waiting !== 'stopped' ? entry.waiting : undefined,
    })),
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

  const shownInChat = ({
    id,
    queued,
    failed,
  }: Sending) => !queued || failed !== undefined || !connected && !queuedIds.has(id)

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
      ...pending.filter(shownInChat).map(s => ({
        id: s.id,
        kind: 'message' as const,
        role: 'user',
        text: s.text,
        at: s.at,
        sending: !s.confirmed && s.failed === undefined,
        unsent: s.failed,
      })),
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

  const deliver = useCallback<Command>(
    async ({
      name,
      args,
    }) => {
      if (name !== 'reply') {
        return command({
          name,
          args,
        })
      }

      const id = args[2] ?? crypto.randomUUID()
      const text = args[1] ?? ''
      const at = new Date().toISOString()
      const queued = repliesQueued({ args })

      const markFailed = ({ reason }: { reason: string }) => {
        forgetSend({ titanId })
        setSending(items => withFailure({
          items,
          id,
          failed: reason,
        }))
        // Saved here too, so a refusal that arrives after the owner left this Titan is still there on return.
        const saved = readUnsent({
          key: titanId,
          titanId: storageIdentity,
        })
        saveUnsent({
          key: titanId,
          titanId: storageIdentity,
          items: [
            ...saved.filter(item => item.id !== id),
            {
              id,
              text,
              at: saved.find(item => item.id === id)?.at ?? at,
              failed: reason,
            },
          ],
        })
      }

      if (!queued) {
        scroll.toEnd()
        streamingAtSend.current = new Set(previousEntries.current.filter(entry => entry.streaming)
          .map(entry => entry.id))
        lastSend.current = id
        sendTurnWorked.current = false
        markSend({ titanId })
      }

      setSending(items => items.some(s => s.id === id) ? withFailure({
        items,
        id,
        failed: undefined,
      }) : [
        ...items,
        {
          id,
          text,
          at,
          confirmed: false,
          queued,
        },
      ])
      const result = await sendChatMessage({
        command,
        card: TITAN_CARD,
        text,
        id,
        queue: queued,
      }).catch((error: Error) => {
        markFailed({ reason: error.message })
        throw error
      })

      // Any answer means the server recorded the message; a Titan that could not take it says why.
      setSending(items => items.map(s => s.id === id ? {
        ...s,
        confirmed: true,
      } : s))

      if (result.state === 'failed' && typeof result.detail === 'string') {
        notify({ text: result.detail })
      }

      return result
    },
    [
      command,
      notify,
      titanId,
      storageIdentity,
    ],
  )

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
        statusName="Titan status"
        reading={queue.reading}
        waiting={queue.waiting}
        state={state}
        aside={running && othrysRuns && !touch && <QueueKeysHint />}
      >
        {running && showsTools && <ActionBubble action={action} since={since} lookup={lookup} />}
      </Running>
    </TaskReferencesProvider>
  ) : null

  const place = useMemo(
    () => ({ titanId }),
    [titanId],
  )
  const growth = width === null ? 'grow' : 'grow-0'

  return (
    <aside
      className={`titan-chat relative flex min-h-0 flex-col overflow-visible bg-(--chat-ground) max-phone:w-screen! max-phone:basis-auto! ${growth} ${CHAT_FRAME}`}
      aria-label="Titan’s chat"
      style={runtimeStyle({
        width: width ?? view.titanWidth,
        flexBasis: width ?? view.titanWidth,
      })}
    >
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
      <ChatPlaceContext value={place}>
        <ChatConnectedContext value={connected}>
          <ChatCommandContext value={command}>
            <TraceTexts.Provider value={readTraces}>
              <Chat
                title="Titan"
                scroll={scroll}
                older={thread.older}
                loadingEarlier={thread.loadingEarlier}
                error={thread.error}
                status={statusLine}
              >
                <Messages
                  catalog={catalog}
                  labelColors={state.labelColors}
                  folds={chat.folds}
                  trailing={chat.trailing}
                  timings={chat.timings}
                  inline={inline}
                  entries={entries}
                  lookup={lookup}
                  assistantLabel="Titan"
                  notify={notify}
                  openTask={openTask}
                  taskReferences={references}
                  comments={comments}
                  drafts={drafts}
                  quote={({ text }) => setDraft({
                    text: quoteInto({
                      draft: drafts.read().text,
                      text,
                    }),
                  })}
                  toolDetails={view.toolDetails}
                  thinkingDetails={view.thinkingDetails}

                  retry={retry}
                />
                <DispatchProposals
                  state={state}
                  command={command}
                  connected={connected}
                  notify={notify}
                />
                {!entries.length && (
                  <>
                    <p className="titan-empty mt-3 text-ui text-muted">
                      What are we working on?
                    </p>
                    {isNewHome && (
                      <FirstStart
                        hasProject={hasProject}
                        command={command}
                        connected={connected}
                        notify={notify}
                        ready={focusComposer}
                      />
                    )}
                  </>
                )}
              </Chat>
            </TraceTexts.Provider>
          </ChatCommandContext>
        </ChatConnectedContext>
      </ChatPlaceContext>
      <Composer
        placeholder={state.pause ? 'Message Titan to resume work' : undefined}
        showFocusShortcut
        titanId={titanId}
        storageIdentity={storageIdentity}
        loadComment={thread.loadComment}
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
      <WidthLine
        label="Resize Titan panel"
        field="titanWidth"
        view={view}
        save={save}
        preview={({ value }) => setWidth(value)}
      />
    </aside>
  )
})
