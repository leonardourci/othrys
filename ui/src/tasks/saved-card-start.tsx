import { useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from './task-view.ts'
import type { Card } from '#tasks/model.ts'
import { neverStarted } from '#tasks/card-status.ts'
import { waitingCardInput } from '#workers/model.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useChatDrafts } from '#web-titan/chat-drafts.ts'
import { sendChatMessage } from '#web-titan/chat-send.ts'
import { useCardAgent } from '#web-workers/card-agent.tsx'
import type { Command } from '#web-app/connection.ts'
import { StartComposer, StartControl } from './start-control.tsx'
import { taskChatKey } from './task-chat.tsx'

// A saved card the owner has not started yet, and that is not starting now.
export const awaitsStart = ({ card }: { card: Card }) =>
  neverStarted({ card }) && !card.replies?.some(reply => waitingCardInput({ reply }))

export function SavedCardStart({
  titanId,
  storageIdentity,
  card,
  edit,
  command,
  connected,
  notify,
}: {
  titanId: string
  storageIdentity: string
  card: Card
  edit(): void
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const [
    prompting,
    setPrompting,
  ] = useSessionView({
    key: taskViewKey({
      titanId,
      id: card.id,
      field: 'start.prompting',
    }),
    initial: false,
  })
  const {
    agent,
    settings,
  } = useCardAgent({
    identity: card.key,
    card,
    command,
    connected,
  })
  // The card's own chat draft, so the prompt is the one its chat composer shows.
  const drafts = useChatDrafts({
    titanId,
    chat: card.id,
    identity: card.key,
    commentsKey: `${taskChatKey({
      titanId,
      card: card.id,
    })}:comments`,
    command,
    connected,
  })
  const confirmed = !!card.updatedAt
  const unavailable = !connected || !confirmed

  const start = async ({ text }: { text: string }) => {
    try {
      await sendChatMessage({
        command,
        card: card.id,
        text,
        id: crypto.randomUUID(),
        agent,
      })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  if (prompting) {
    return (
      <StartComposer
        titanId={titanId}
        storageIdentity={storageIdentity}
        card={card.id}
        title={card.title}
        description={card.brief ?? ''}
        project={card.project}
        drafts={drafts}
        settings={settings}
        unavailable={unavailable}
        start={async ({ text }) => {
          setPrompting(false)
          drafts.setDraft({ text: '' })
          await start({ text })
        }}
        back={() => setPrompting(false)}
        command={command}
        notify={notify}
      />
    )
  }

  return (
    <div className="flex items-center justify-end gap-1 max-phone:justify-start">
      <IconButton
        icon="edit"
        label="Edit title and description"
        size="small"
        disabled={!connected}
        onClick={edit}
      />
      <StartControl
        agent={agent}
        disabled={unavailable}
        start={() => void start({ text: card.brief?.trim() || card.title })}
        prompt={() => setPrompting(true)}
        command={command}
        connected={connected}
      />
    </div>
  )
}
