import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { commentsOnDrawing } from '#chat/comment-message.ts'
import { DrawingNotes } from '#web-drawings/drawing-notes.tsx'
import { joinMessageParts } from '#chat/message-parts.ts'
import { workerConversation } from '#chat/turn-folds.ts'
import { shareUnchangedBranches } from '#web-shared/stable.ts'
import { liveStatusLabel, observedStatus } from './observed-status.ts'
import type { PendingTurn } from '#web-agents/pending-turns.ts'
import type { AgentConfig } from '#workers/model.ts'
import { useCardAgent, RepositoryPicker } from '#web-agents/card-agent.tsx'
import { useRef, useState, useMemo } from 'react'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { neverStarted } from '#tasks/card-status.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import type { CurrentAction } from '#chat/calls.ts'
import type { ViewPreferences } from '#preferences/model.ts'
import { traces } from '#preferences/view.ts'
import type { Command } from '#web-connection/connection.ts'
import { repliesQueued } from '#web-chat/chat-send.ts'
import { ComposerQueue, QUEUE_UNAVAILABLE } from '#web-chat/composer-queue.tsx'
import { queuedCardReplies } from '#messages/queue/order.ts'
import { useTraceReader } from '#web-chat/trace-texts.ts'
import { ActionBubble } from '#web-chat/action-bubble.tsx'
import { useChatScroll } from '#web-chat/chat-scroll.ts'
import { CHAT_FRAME } from '#web-chat/chat-view.tsx'
import { ChatConversation } from '#web-chat/conversation-view.tsx'
import { useComposerSources } from '#web-chat/composer-sources.tsx'
import { useChatThread } from '#web-chat/chat-thread.ts'
import { Running } from '#web-chat/running-indicator.tsx'
import { Composer } from '#web-chat/composer.tsx'
import { UsageDetails, UsageRing } from '#web-accounts/usage-ring.tsx'
import { useChatDrafts, useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { useOthrysLookup } from '#web-chat/othrys-action.ts'
import { quoteInto } from '#web-chat/chat.ts'
import { Icon } from '#web-shared/icons.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { useMessageDelivery } from '#web-chat/message-delivery.ts'

const NO_WAKE_QUEUE: [] = []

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
    ,
    closeAssigning,
    showAssigning,
  ] = useDisclosure({ initial: false })
  const answeringTitan = card.needsYou?.audience === 'owner'
  const showRepository = !answeringTitan && !outside && !project
  const repositories = (state.projects ?? []).filter(project => !project.detached)
    .map(project => ({
      value: project.name,
      label: project.name,
    }))

  const confirmedEntries = useMemo(
    () => joinMessageParts({ entries: live?.entries ?? [] }),
    [live],
  )
  const delivery = useMessageDelivery({
    titanId,
    storageIdentity,
    card: card.id,
    entries: confirmedEntries,
    outside,
    queued: new Set(queuedCardReplies({ card }).map(reply => reply.id)),
    connected,
    command,
  })
  const drafts = useChatDrafts({
    titanId,
    chat: card.id,
    identity: card.key,
    commentsKey: `${delivery.key}:comments`,
    command,
    connected: connected && !!card.updatedAt,
  })
  const draft = useDraftSnapshot({ drafts })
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
  const entries = [
    ...delivery.entries,
    ...delivery.pending,
  ].map(entry => ({
    ...entry,
    renderKey: `${entry.replyId ?? entry.messageId ?? entry.id}:${entry.part ?? 0}`,
  }))
  const send = ({
    id,
    text,
    targetAgent = agent,
    queue = false,
  }: {
    id: string
    text: string
    targetAgent?: AgentConfig
    queue?: boolean
  }) => delivery.send({
    id,
    text,
    targetAgent,
    queue,
    outside,
    toTitan: answeringTitan && !commentsOnDrawing({ text }),
  })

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
      status={liveStatus}
      statusName="Worker status"
      reading={NO_WAKE_QUEUE}
      waiting={NO_WAKE_QUEUE}
      state={state}
    >
      {working && (view.focusMode || showsTools) && (
        <ActionBubble
          action={action}
          since={since}
          lookup={lookup}
          titleOnly={!showsTools}
        />
      )}
    </Running>
  )

  const notesOnDrawing = draft.comments.some(({ drawing }) => drawing)
  const receiver = !answeringTitan ? 'worker' : notesOnDrawing ? 'worker and Titan' : 'Titan'
  const firstWords = neverStarted({ card }) ? 'What should the agent do first?' : `Message ${receiver}…`
  const unavailable = card.agent ? live?.unavailable : undefined

  return (
    <section className={`task-chat flex min-h-0 min-w-0 flex-1 flex-col border-line ${CHAT_FRAME}`} aria-label={`Worker chat for ${card.title}`}>
      <ChatConversation
        place={place}
        connected={connected}
        command={command}
        readTraces={readTraces}
        title={card.title}
        scroll={scroll}
        older={thread.older}
        loadingEarlier={thread.loadingEarlier}
        error={thread.error}
        status={statusLine}
        notice={unavailable && <Tooltip content={unavailable}><span aria-label="Conversation unavailable"><Icon name="warning" /></span></Tooltip>}
        messages={{
          notes: live?.notes,
          catalog,
          labelColors: state.labelColors,
          entries: conversation.entries,
          lookup,
          drafts,
          comments: draft.comments,
          quote: ({ text }) => drafts.setDraft({
            text: quoteInto({
              draft: drafts.read().text,
              text,
            }),
          }),
          timings: new Map(Object.entries(conversation.timings)),
          folds: new Map(Object.entries(conversation.folds)),
          trailing: new Map(Object.entries(conversation.trailing)),
          toolDetails: view.toolDetails,
          thinkingDetails: view.thinkingDetails,
          assistantLabel: 'Worker',
          notify,
          removeMessage: ({ entry }) => delivery.remove({
            entry,
            drafts,
          }).catch(error => notify({ text: (error as Error).message })),
          retry: ({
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
          },
        }}
      />
      {showRepository && (
        <div className="mx-(--chat-inset) mb-2">
          <RepositoryPicker
            value={chosenRepository}
            repositories={repositories}
            disabled={!connected || assigning || card.createdSeq === 0}
            change={async ({ value }) => {
              chooseRepository(value)
              showAssigning()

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
                closeAssigning()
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
        usageDetails={!answeringTitan && card.agent && (
          <UsageDetails
            card={card}
            command={command}
            connected={connected}
          />
        )}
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
