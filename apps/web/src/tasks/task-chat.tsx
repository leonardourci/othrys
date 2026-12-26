import { ChatCommandContext } from '#web-chat/chat-document.tsx'
import { ChatConnectedContext, ChatPlaceContext } from '#web-chat/home-route.ts'
import { commentsOnDrawing } from '#chat/comment-message.ts'
import { DrawingNotes } from '#web-drawings/drawing-notes.tsx'
import { joinMessageParts } from '#chat/history.ts'
import { workerConversation } from '#chat/turn-folds.ts'
import { shareUnchangedBranches } from '#web-shared/stable.ts'
import { liveStatusLabel, observedStatus } from './observed-status.ts'
import type { PendingTurn } from '#web-agents/pending-turns.ts'
import type { AgentConfig } from '#workers/model.ts'
import { queuedAgentLabel } from '#agents/providers.ts'
import { useCardAgent, RepositoryPicker } from '#web-agents/card-agent.tsx'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useMemo } from 'react'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { neverStarted } from '#tasks/card-status.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import type { CurrentAction } from '#chat/calls.ts'
import type { ViewPreferences } from '#preferences/model.ts'
import { traces } from '#preferences/view.ts'
import { stored, save as saveLocal } from '#web-connection/connection-storage.ts'
import type { Command } from '#web-connection/connection.ts'
import { repliesQueued, sendChatMessage } from '#web-chat/chat-send.ts'
import { ComposerQueue, QUEUE_UNAVAILABLE, waitsInQueue } from '#web-chat/composer-queue.tsx'
import { QueueKeysHint } from '#web-chat/queue-keys-hint.tsx'
import { queuedCardReplies } from '#messages/queue/order.ts'
import { useTouch } from '#web-shared/screen.ts'
import { TraceTexts, useTraceReader } from '#web-chat/trace-texts.ts'
import { Messages, type ChatEntry } from '#web-chat/messages.tsx'
import { ActionBubble } from '#web-chat/action-bubble.tsx'
import { useChatScroll } from '#web-chat/chat-scroll.ts'
import { CHAT_FRAME, Chat } from '#web-chat/chat-view.tsx'
import { useComposerSources } from '#web-chat/composer-sources.tsx'
import { useChatThread } from '#web-chat/chat-thread.ts'
import { Running } from '#web-chat/running-indicator.tsx'
import { Composer } from '#web-chat/composer.tsx'
import { UsageRing } from '#web-accounts/usage-ring.tsx'
import { useChatDrafts, useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { useOthrysLookup } from '#web-chat/othrys-action.ts'
import { quoteInto } from '#web-chat/chat.ts'
import { Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { CommandFailure, createPendingResource } from '#web-shared/pending-intents.ts'

type WorkerMessage = ChatEntry & {
  targetAgent?: AgentConfig
  toTitan?: boolean
  queued?: boolean
}

type ReplyResource = ReturnType<typeof createPendingResource<WorkerMessage[], WorkerMessage>>
const replies = new Map<string, ReplyResource>()
const NO_WAKE_QUEUE: [] = []

function taskChatKey({
  titanId,
  card,
}: {
  titanId: string
  card: string
}) {
  const installation = document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content

  return `${location.origin}:${installation}:${titanId}:${card}`
}

function workerQueue({
  card,
  outside,
  answeringTitan,
  drafts,
  command,
  notify,
}: {
  card: Card
  outside: boolean
  answeringTitan: boolean
  drafts: ChatDrafts
  command: Command
  notify({ text }: { text: string }): void
}) {
  if (answeringTitan) {
    return undefined
  }

  if (outside) {
    return { unavailable: QUEUE_UNAVAILABLE }
  }

  const messages = queuedCardReplies({ card }).map(reply => ({
    id: reply.id,
    text: reply.text ?? '',
  }))

  return {
    list: (
      <ComposerQueue
        card={card.id}
        messages={messages}
        held={card.messageQueue?.held?.reason}
        drafts={drafts}
        command={command}
        notify={notify}
      />
    ),
  }
}

export function TaskChat({
  titanId,
  storageIdentity,
  card,
  state,
  live,
  action,
  view,
  command,
  connected,
  notify,
  pendingTurn,
}: {
  titanId: string
  storageIdentity: string
  card: Card
  state: TitanState
  live: ThreadPage | null | undefined
  action?: CurrentAction
  pendingTurn?: PendingTurn
  view: ViewPreferences
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const scroll = useChatScroll()
  const { catalog } = useComposerSources()
  const {
    agent,
    settings,
    outside,
  } = useCardAgent({
    identity: card.key,
    card,
    command,
    connected,
  })
  const project = state.projects?.find(project =>
    !project.detached && project.name === card.project)
  const [
    chosenRepository,
    chooseRepository,
  ] = useState('')
  const [
    assigning,
    setAssigning,
  ] = useState(false)
  const answeringTitan = card.needsYou?.audience === 'owner'
  const showRepository = !answeringTitan && !outside && !project
  const repositories = (state.projects ?? []).filter(project => !project.detached)
    .map(project => ({
      value: project.name,
      label: project.name,
    }))

  const key = taskChatKey({
    titanId,
    card: card.id,
  })
  const [resource] = useState(() => {
    const existing = replies.get(key)

    if (existing) {
      return existing
    }

    const created = createPendingResource<WorkerMessage[], WorkerMessage>({
      scope: key,
      confirmed: [],
      adapter: {
        project: ({
          state,
          patch,
        }) => [
          ...state,
          patch,
        ],
        represented: ({
          state,
          intent,
        }) => state.some(entry =>
          entry.id === intent.id || entry.replyId === intent.id || entry.messageId === intent.id),
      },
    })
    const pending = stored<{
      id: string
      text: string
      targetAgent?: AgentConfig
      toTitan?: boolean
      queued?: boolean
      error?: string
    }[]>({
      key: `${key}:pending`,
      fallback: [],
    })

    for (const message of pending) {
      created.enqueue({
        id: message.id,
        targets: [card.id],
        delivery: 'idempotent',
        patch: {
          id: message.id,
          replyId: message.id,
          role: 'user',
          kind: 'message',
          text: message.text,
          targetAgent: message.targetAgent,
          toTitan: message.toTitan,
          queued: message.queued,
          sending: true,
        },
      })
      const error = new CommandFailure({
        message: message.error ?? 'Checking…',
        code: 'RESTORED',
        outcome: message.error ? 'refused' : 'unknown',
      })

      if (message.error) {
        created.refuse({
          id: message.id,
          error,
        })
      } else {
        created.unknown({
          id: message.id,
          error,
        })
      }
    }

    created.subscribe(() => saveLocal({
      key: `${key}:pending`,
      value: created.snapshot().intents
        .filter(intent => intent.stage !== 'confirmed')
        .map(intent => ({
          id: intent.id,
          text: intent.patch.text,
          targetAgent: intent.patch.targetAgent,
          toTitan: intent.patch.toTitan,
          queued: intent.patch.queued,
          error: intent.stage === 'refused' ? intent.error?.message : undefined,
        })),
    }))
    replies.set(
      key,
      created,
    )

    return created
  })
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )
  const drafts = useChatDrafts({
    titanId,
    chat: card.id,
    identity: card.key,
    commentsKey: `${key}:comments`,
    command,
    connected: connected && !!card.updatedAt,
  })
  const draft = useDraftSnapshot({ drafts })
  useLayoutEffect(
    () => {
      if (live) {
        resource.confirm({
          state: joinMessageParts({ entries: live.entries }),
        })
      }
    },
    [
      live,
      resource,
    ],
  )
  const thread = useChatThread({
    card: card.id,
    session: card.agent?.sessionId,
    page: live,
    command,
    connected,
    scroll,
  })
  const lookup = useOthrysLookup({ state })
  const readTraces = useTraceReader({
    card: card.id,
    command,
  })
  const failed = snapshot.intents.filter(intent => intent.stage === 'refused')
    .map(intent => ({
      ...intent.patch,
      sending: false,
      unsent: intent.error?.message,
    }))
  const queuedIds = new Set(queuedCardReplies({ card }).map(reply => reply.id))
  const entries = [
    ...snapshot.view.filter(entry => !waitsInQueue({
      entry,
      queued: queuedIds,
    })).map(entry => {
      const intent = snapshot.intents.find(intent => intent.id === entry.id)

      return {
        ...entry,
        unsent: entry.receipt === 'failed' && entry.waiting !== 'stopped' ? entry.waiting : entry.unsent,
        waiting: intent?.patch.targetAgent
          ? queuedAgentLabel({ agent: intent.patch.targetAgent }) : entry.waiting,
        checking: intent?.stage === 'unknown',
        sending: !!intent && intent.stage !== 'confirmed',
      }
    }),
    ...failed,
  ].map(entry => ({
    ...entry,
    renderKey: `${entry.replyId ?? entry.messageId ?? entry.id}:${entry.part ?? 0}`,
  }))

  const send = async ({
    id,
    text,
    targetAgent = agent,
    queue = false,
  }: {
    id: string
    text: string
    targetAgent?: AgentConfig
    queue?: boolean
  }) => {
    const existing = resource.snapshot().intents.find(intent => intent.id === id)
    const toTitan = existing ? existing.patch.toTitan === true
      : answeringTitan && !commentsOnDrawing({ text })
    const queued = existing ? existing.patch.queued === true : queue

    if (existing && existing.stage !== 'confirmed') {
      resource.retry({ id })
    } else if (!existing) {
      resource.enqueue({
        id,
        targets: [card.id],
        delivery: 'idempotent',
        patch: {
          id,
          replyId: id,
          role: 'user',
          kind: 'message',
          text,
          receipt: 'queued',
          targetAgent: toTitan ? undefined : targetAgent,
          toTitan,
          queued,
          at: new Date().toISOString(),
          sending: true,
        },
      })
    }

    try {
      resource.sending({ id })
      await sendChatMessage({
        command,
        card: card.id,
        text,
        id,
        agent: targetAgent,
        outside,
        toTitan,
        queue: queued,
        onChecking: () => resource.unknown({
          id,
          error: new CommandFailure({
            message: 'Checking…',
            code: 'CHECKING',
            outcome: 'unknown',
          }),
        }),
      })
      resource.accept({ id })
    } catch (error) {
      const failure = error instanceof CommandFailure ? error : new CommandFailure({
        message: String(error),
        code: 'FAILED',
      })

      if (failure.outcome === 'unknown') {
        resource.unknown({
          id,
          error: failure,
        })
      } else {
        resource.refuse({
          id,
          error: failure,
        })
      }
    }
  }

  useEffect(
    () => {
      if (!connected) {
        return
      }

      for (const intent of resource.snapshot().intents) {
        if (intent.stage === 'unknown') {
          send({
            id: intent.id,
            text: intent.patch.text,
            targetAgent: intent.patch.targetAgent,
          })
        }
      }
    },
    [
      connected,
      resource,
    ],
  )

  const liveStatus = observedStatus({
    card,
    state,
    action,
    pending: pendingTurn,
  })
  const working = liveStatus.kind === 'working'
  const nativeWorking = (card.sessionActivity ?? card.activity) === 'working'
  const {
    tools: showsTools,
    thinking: showsThinking,
  } = traces({
    view,
    card: card.id,
  })
  const shownBefore = useRef<ReturnType<typeof workerConversation>>(undefined)
  // Folds of unchanged turns keep their identity, so a streaming reply redraws only its own turn.
  const conversation = shareUnchangedBranches({
    previous: shownBefore.current,
    next: workerConversation({
      entries,
      working: nativeWorking,
      tools: showsTools,
      thinking: showsThinking,
    }),
  })
  shownBefore.current = conversation
  const since = card.workingSince ?? null
  const touch = useTouch()
  const queue = workerQueue({
    card,
    outside,
    answeringTitan,
    drafts,
    command,
    notify,
  })
  const status = liveStatusLabel({
    status: liveStatus,
  })
  const place = useMemo(
    () => ({
      titanId,
      task: card.id,
    }),
    [
      titanId,
      card.id,
    ],
  )
  const statusLine = (
    <Running
      since={since}
      running={working}
      label={status}
      statusName="Worker status"
      reading={NO_WAKE_QUEUE}
      waiting={NO_WAKE_QUEUE}
      state={state}
      aside={working && queue?.list && !touch && <QueueKeysHint />}
    >
      {working && showsTools && <ActionBubble action={action} since={since} lookup={lookup} />}
    </Running>
  )

  const notesOnDrawing = draft.comments.some(({ drawing }) => drawing)
  const receiver = !answeringTitan ? 'worker' : notesOnDrawing ? 'worker and Titan' : 'Titan'
  const firstWords = neverStarted({ card }) ? 'What should the agent do first?' : `Message ${receiver}…`

  return (
    <section className={`task-chat flex min-h-0 min-w-0 flex-col border-l border-line ${CHAT_FRAME}`} aria-label={`Worker chat for ${card.title}`}>
      <ChatPlaceContext value={place}>
        <ChatConnectedContext value={connected}>
          <ChatCommandContext value={command}>
            <TraceTexts.Provider value={readTraces}>
              <Chat
                title={card.title}
                scroll={scroll}
                older={thread.older}
                loadingEarlier={thread.loadingEarlier}
                error={thread.error}
                status={statusLine}
              >
                {live?.unavailable && card.agent && <Tooltip content={live.unavailable}><span aria-label="Conversation unavailable"><Icon name="warning" /></span></Tooltip>}
                <Messages
                  catalog={catalog}
                  labelColors={state.labelColors}
                  entries={conversation.entries}
                  lookup={lookup}
                  drafts={drafts}
                  comments={draft.comments}
                  quote={({ text }) => drafts.setDraft({
                    text: quoteInto({
                      draft: drafts.read().text,
                      text,
                    }),
                  })}
                  timings={new Map(Object.entries(conversation.timings))}
                  folds={new Map(Object.entries(conversation.folds))}
                  trailing={new Map(Object.entries(conversation.trailing))}
                  toolDetails={view.toolDetails}
                  thinkingDetails={view.thinkingDetails}
                  assistantLabel="Worker"
                  notify={notify}
                  retry={({
                    id,
                    replyId,
                    text,
                    targetAgent,
                  }) => {
                    scroll.toEnd()
                    send({
                      id: replyId ?? id,
                      text,
                      targetAgent,
                    })
                  }}
                />
              </Chat>
            </TraceTexts.Provider>
          </ChatCommandContext>
        </ChatConnectedContext>
      </ChatPlaceContext>
      {showRepository && (
        <div className="mx-(--chat-inset) mb-2">
          <RepositoryPicker
            value={chosenRepository}
            repositories={repositories}
            disabled={!connected || assigning || card.createdSeq === 0}
            change={async ({ value }) => {
              chooseRepository(value)
              setAssigning(true)

              try {
                const receipt = await command({
                  name: 'task',
                  args: [
                    'project',
                    card.id,
                    '--project',
                    value,
                    '--event-id',
                    crypto.randomUUID(),
                  ],
                })

                if (receipt && typeof receipt === 'object' && 'worker' in receipt
                  && typeof receipt.worker === 'string' && receipt.worker.startsWith('not moved:')) {
                  notify({ text: receipt.worker })
                }
              } catch (error) {
                chooseRepository('')
                notify({ text: error instanceof Error ? error.message : String(error) })
              } finally {
                setAssigning(false)
              }
            }}
          />
        </div>
      )}
      <DrawingNotes drafts={drafts} />
      <Composer
        showFocusShortcut
        titanId={titanId}
        storageIdentity={storageIdentity}
        card={card.id}
        title={card.title}
        drafts={drafts}
        thread={live ?? null}
        settings={answeringTitan ? undefined : settings}
        meter={!answeringTitan && card.agent && (
          <UsageRing
            card={card}
            command={command}
            connected={connected}
          />
        )}
        stop={card.agent?.host === 'othrys' && nativeWorking ? async () => {
          await command({
            name: 'task',
            args: [
              'stop',
              card.id,
            ],
          })
        } : undefined}
        stopLabel="Stop worker"
        queue={queue}
        stopTitle="Stop worker’s turn"
        fieldLabel={`Message ${receiver}`}
        placeholder={answeringTitan ? `Message ${receiver}…` : firstWords}
        sendLabel={`Send to ${receiver}`}
        unavailable={assigning || card.createdSeq === 0}
        loadComment={thread.loadComment}
        command={async ({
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

          const queued = repliesQueued({ args })

          if (!queued) {
            scroll.toEnd()
          }

          await send({
            id: args[2] ?? crypto.randomUUID(),
            text: args[1] ?? '',
            queue: queued,
          })

          return {}
        }}
        notify={notify}
      />
    </section>
  )
}
