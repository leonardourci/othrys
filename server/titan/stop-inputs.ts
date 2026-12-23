import { applyDecision } from '#core/decision.ts'
import { ownerActor } from '#core/actors.ts'
import type { Writer } from '#core/writer.ts'
import { titanEvent } from './titan.ts'
import { TITAN_CARD } from './identity.ts'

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
      && !message.received && !message.stopped && !message.queued
      && message.action === 'send' && ownerActor({ actor: message.actor }))
    .map(message => message.id)

  if (!messages.length) {
    return
  }

  markMessagesStopped({
    writer,
    messages,
    at,
  })
}

export function markMessagesStopped({
  writer,
  messages,
  at,
  removed = false,
}: {
  writer: Writer
  messages: string[]
  at: string
  removed?: boolean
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
        data: removed ? {
          messages,
          removed,
        } : { messages },
      },
    }),
  })
}
