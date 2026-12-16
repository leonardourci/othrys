import { applyDecision } from '#core/decision.ts'
import { ownerActor } from '#core/actors.ts'
import type { Writer } from '#core/writer.ts'
import { titanEvent } from './titan.ts'
import { TITAN_CARD } from './identity.ts'

// Marks the owner's messages among ids as stopped, unless Titan already received them.
export function stopTitanInputs({
  writer,
  ids,
  at,
}: {
  writer: Writer
  ids: readonly string[]
  at: string
}) {
  const messages = (writer.state.titanMessages ?? [])
    .filter(message => !message.toOwner && ids.includes(message.id)
      && !message.received && !message.stopped
      && message.action === 'send' && ownerActor({ actor: message.actor }))
    .map(message => message.id)

  if (!messages.length) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        at,
        actor: 'othrys',
      },
      change: {
        type: 'titan.input-stopped',
        data: { messages },
      },
    }),
  })
}

// Withdraws a message to the owner: it leaves the owner's waiting list and the chat.
export function withdrawOwnerMessage({
  writer,
  id,
  at,
}: {
  writer: Writer
  id: string
  at: string
}) {
  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        at,
        actor: 'othrys',
      },
      change: {
        type: 'titan.input-stopped',
        data: { messages: [id] },
      },
    }),
  })
}
