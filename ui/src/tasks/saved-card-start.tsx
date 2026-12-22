import { useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from './task-view.ts'
import type { Card } from '#tasks/model.ts'
import { neverStarted } from '#tasks/card-status.ts'
import { waitingCardInput } from '#workers/model.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useChatDrafts } from '#web-titan/chat-drafts.ts'
import { sendChatMessage } from '#web-titan/chat-send.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useCardAgent } from '#web-workers/card-agent.tsx'
import type { Command } from '#web-app/connection.ts'
import { StartComposer, StartControl } from './start-control.tsx'
import { taskChatKey } from './task-chat.tsx'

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

  const start = ({
    text,
    id,
  }: {
    text: string
    id: string
  }) => sendChatMessage({
    command,
    card: card.id,
    text,
    id,
    agent,
  })

  const failed = ({ error }: { error: unknown }) => notify({
    text: error instanceof Error ? error.message : String(error),
  })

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
        start={async ({
          text,
          id,
        }) => {
          try {
            await start({
              text,
              id,
            })
            setPrompting(false)
          } catch (error) {
            // The composer emptied its field to send; a refused start gets its prompt back.
            const refused = !(error instanceof CommandFailure) || error.outcome === 'refused'

            if (refused && !drafts.read().text.trim()) {
              drafts.setDraft({ text })
            }

            failed({ error })
          }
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
        start={() => void start({
          text: card.brief?.trim() || card.title,
          // One ID per card, so a retried Start never queues a second start.
          id: `${card.id}:start`,
        }).catch((error: unknown) => failed({ error }))}
        prompt={() => setPrompting(true)}
        command={command}
        connected={connected}
      />
    </div>
  )
}
