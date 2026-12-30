import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { knownCards } from '#tasks/select.ts'
import { revealComment } from '#web-chat/comment-reveal.ts'
import { useLayoutEffect, useMemo, useState, type ComponentProps } from 'react'
import type { HypnosSummary as SavedSummary, HypnosSummaryReceipt } from '#hypnos/page.ts'
import { ChatConversation } from '#web-chat/conversation-view.tsx'
import { useChatScroll } from '#web-chat/chat-scroll.ts'
import { TaskReferencesProvider } from '#web-tasks/task-reference.tsx'
import { taskReferences } from '#web-tasks/task-references.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { clock } from '#web-shared/time.ts'
import { periodLabel, SummaryHistory } from './history.tsx'
import { useHypnos } from './resource.ts'
import { PLACE_LOST } from '#web-drawings/drawing-page.tsx'
import { SummaryDrawing, type DrawingOwner } from './summary-drawing.tsx'
import { SummaryFacts } from './summary-facts.tsx'
import { usePeriodRead } from './summary-read.ts'
import { summaryReference } from './summary-reference.ts'
import { useHypnosView } from './view.tsx'

type Conversation = ComponentProps<typeof ChatConversation>
type SummaryProps = Pick<Conversation, 'place' | 'command' | 'connected' | 'readTraces'> & {
  focusComment?: string
  clearFocus(): void
  messages: Pick<Conversation['messages'], 'drafts' | 'comments' | 'lookup' | 'notify' | 'quote' | 'taskReferences' | 'assistantLabel'>
}

function SummaryHeading({
  receipt,
  newer,
}: {
  receipt: HypnosSummaryReceipt
  newer: boolean
}) {
  const {
    summary,
    period,
    behind,
  } = receipt
  const heading = period.endedAt ? 'While you were away' : 'While you’re away'
  const status = summary ? `Updated ${clock({ at: summary.at })}` : 'No saved summary yet.'

  return (
    <header className="mb-4 flex flex-col gap-1.5">
      <h1 className="text-workspace font-medium">{heading}</h1>
      <p className="text-ui text-muted">{periodLabel({ period })}</p>
      <div role="status" className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted">
        <span>{status}</span>
        {newer && <span className="text-gold">A newer summary will appear when you leave this comment.</span>}
        {behind && <span className="text-gold">Activity is ahead of the summary.</span>}
      </div>
      {receipt.warnings.map(warning => <ErrorBanner key={warning} role="alert">{warning}</ErrorBanner>)}
    </header>
  )
}

function PeriodConversation({
  period,
  messages,
  focusComment,
  clearFocus,
  ...conversation
}: SummaryProps & { period: string }) {
  const view = useHypnosView()
  const {
    command,
    connected,
  } = conversation
  const {
    value,
    error,
  } = usePeriodRead<HypnosSummaryReceipt>({
    command,
    connected,
    period,
  })
  const scroll = useChatScroll({ followLatest: false })
  useLayoutEffect(
    () => {
      if (!focusComment || !value && !error) {
        return
      }

      const host = scroll.content.current?.querySelector<HTMLElement>('.messages')
      const comment = messages.comments.find(item => item.id === focusComment)

      if (value && comment && host && !revealComment({
        host,
        comment,
      })) {
        messages.notify({ text: 'The summary has changed. Your original quote is saved in Comments.' })
      }

      clearFocus()
    },
    [
      focusComment,
      value,
      error,
      messages.comments,
      clearFocus,
      scroll.content,
    ],
  )

  const hours = useSharedSettings()?.doneAfterHours
  const {
    owners,
    references,
  } = useMemo(
    () => {
      const references = { ...messages.taskReferences }
      const owners = new Map<string, DrawingOwner>()
      const now = Date.now()

      for (const workspace of view.workspaces ?? []) {
        const titanId = workspace.navigation.titanId
        const {
          state,
          connected,
          actions,
        } = workspace
        const labels = titanId === view.titanId ? messages.taskReferences : taskReferences({
          state,
          actions,
          connected,
          hours,
          now,
        })

        for (const card of Object.values(knownCards({ state }))) {
          if (!state.cards[card.id] && owners.has(card.id)) {
            continue
          }

          const label = labels?.[card.id]

          if (label) {
            references[card.id] = label
          }

          owners.set(
            card.id,
            {
              card,
              titanId,
              connected,
            },
          )
        }
      }

      return {
        owners,
        references,
      }
    },
    [
      messages.taskReferences,
      view.workspaces,
      view.titanId,
      hours,
    ],
  )

  const openTask = ({ id }: { id: string }) => {
    const titanId = owners.get(id)?.titanId

    if (titanId) {
      view.openTask({
        task: {
          id,
          titanId,
        },
      })
    } else {
      messages.notify({ text: 'This task is unavailable.' })
    }
  }

  const [
    editing,
    setEditing,
  ] = useState<{
    id: string
    summary: SavedSummary
  }>()
  const saved = value?.summary
  const focused = editing && messages.comments.some(comment => comment.id === editing.id)
  const summary = focused ? editing.summary : saved
  const newer = !!saved && saved.revision !== summary?.revision
  const reference = summaryReference({
    period,
    revision: summary?.revision ?? 0,
  })
  const entries: Conversation['messages']['entries'] = summary ? [
    {
      id: reference,
      renderKey: period,
      reference,
      role: 'assistant',
      kind: 'message',
      text: summary.body,
      at: summary.at,
    },
  ] : []
  const drawings = saved?.drawings ?? value?.drawings ?? []

  return (
    <ChatConversation
      {...conversation}
      title="Hypnos summary"
      loadingEarlier={false}
      scroll={scroll}
      error={error}
      notice={value ? <SummaryHeading receipt={value} newer={newer} /> : !error && <p role="status">Reading summary…</p>}
      messages={{
        ...messages,
        entries,
        onCommentFocus: ({ id }) => setEditing(id && summary ? {
          id,
          summary,
        } : undefined),
        timings: new Map(),
        taskReferences: references,
        openTask,
      }}
    >
      <TaskReferencesProvider references={references} openTask={openTask}>
        {drawings.map(pin => (
          <SummaryDrawing
            key={`${pin.taskId}:${pin.name}`}
            pin={pin}
            owner={owners.get(pin.taskId)}
            drafts={messages.drafts}
            period={period}
            revision={saved?.revision ?? 0}
            lost={() => messages.notify({ text: PLACE_LOST })}
          />
        ))}
        {value && <SummaryFacts receipt={value} />}
      </TaskReferencesProvider>
    </ChatConversation>
  )
}

export function HypnosSummary({
  showChat,
  ...props
}: SummaryProps & { showChat(): void }) {
  const view = useHypnosView()
  const { confirmed } = useHypnos()
  const [
    history,
    toggleHistory,
    closeHistory,
  ] = useDisclosure({ initial: false })
  const latest = confirmed?.available && confirmed.period?.id
  const period = view.summary === 'latest' ? latest : view.summary
  const empty = confirmed ? 'No Away periods yet.' : 'Reading summary…'
  const error = confirmed && !confirmed.available ? confirmed.error : undefined

  return (
    <>
      <div className="mx-(--chat-inset) flex flex-wrap items-center justify-between pt-3">
        <Button className="-ml-2" onClick={showChat}><Icon name="chevron_left" size={ICON_SIZE.inline} />Titan chat</Button>
        <Button className="-mr-2" onClick={toggleHistory}><Icon name="reminder" size={ICON_SIZE.inline} />Earlier</Button>
      </div>
      {period ? <PeriodConversation key={period} {...props} period={period} /> : (
        <div className="mx-(--chat-inset) flex-1 pt-6">
          {error ? <ErrorBanner role="alert">{error}</ErrorBanner> : <p role="status">{empty}</p>}
        </div>
      )}
      {history && (
        <SummaryHistory
          command={props.command}
          connected={props.connected}
          close={closeHistory}
        />
      )}
    </>
  )
}
