import { useEffect, useRef, useState } from 'react'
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
import { AgentStartLabel, StartComposer, StartControl } from './start-control.tsx'
import { taskChatKey } from './task-chat.tsx'

export const awaitsStart = ({ card }: { card: Card }) =>
  neverStarted({ card }) && !card.replies?.some(reply => waitingCardInput({ reply }))

const errorText = ({ error }: { error: unknown }) =>
  error instanceof Error ? error.message : String(error)

interface CardProps {
  card: Card
  command: Command
  connected: boolean
}

function CardStartLabel({
  card,
  command,
  connected,
}: CardProps) {
  const { agent } = useCardAgent({
    identity: card.key,
    card,
    command,
    connected,
  })

  return (
    <AgentStartLabel
      agent={agent}
      command={command}
      connected={connected}
    />
  )
}

// Mounted by a press on Start: it sends once with the agent the card's pickers hold, then reports back.
function PlainStart({
  card,
  command,
  connected,
  done,
  notify,
}: CardProps & {
  done(): void
  notify({ text }: { text: string }): void
}) {
  const { agent } = useCardAgent({
    identity: card.key,
    card,
    command,
    connected,
  })
  const sent = useRef(false)
  useEffect(
    () => {
      if (sent.current) {
        return
      }

      sent.current = true
      sendChatMessage({
        command,
        card: card.id,
        text: card.brief?.trim() || card.title,
        // One ID per card, so a repeated Start never queues a second start.
        id: `${card.id}:start`,
        agent,
      }).catch((error: unknown) => notify({ text: errorText({ error }) }))
        .finally(done)
    },
    [],
  )

  return null
}

function PromptStart({
  titanId,
  storageIdentity,
  card,
  command,
  connected,
  unavailable,
  close,
  notify,
}: CardProps & {
  titanId: string
  storageIdentity: string
  unavailable: boolean
  close(): void
  notify({ text }: { text: string }): void
}) {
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
          await sendChatMessage({
            command,
            card: card.id,
            text,
            id,
            agent,
          })
          close()
        } catch (error) {
          // The composer emptied its field to send; a refused start gets its prompt back.
          const refused = !(error instanceof CommandFailure) || error.outcome === 'refused'

          if (refused && !drafts.read().text.trim()) {
            drafts.setDraft({ text })
          }

          notify({ text: errorText({ error }) })
        }
      }}
      back={close}
      command={command}
      notify={notify}
    />
  )
}

export function SavedCardStart({
  titanId,
  storageIdentity,
  card,
  edit,
  command,
  connected,
  notify,
}: CardProps & {
  titanId: string
  storageIdentity: string
  edit(): void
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
  const [
    starting,
    setStarting,
  ] = useState(false)
  const unavailable = !connected || !card.updatedAt

  if (prompting) {
    return (
      <PromptStart
        titanId={titanId}
        storageIdentity={storageIdentity}
        card={card}
        command={command}
        connected={connected}
        unavailable={unavailable}
        close={() => setPrompting(false)}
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
        label={(
          <CardStartLabel
            card={card}
            command={command}
            connected={connected}
          />
        )}
        disabled={unavailable || starting}
        start={() => setStarting(true)}
        prompt={() => setPrompting(true)}
      />
      {starting && (
        <PlainStart
          card={card}
          command={command}
          connected={connected}
          done={() => setStarting(false)}
          notify={notify}
        />
      )}
    </div>
  )
}
