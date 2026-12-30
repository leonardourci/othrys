import { applyDecision } from '#store/decision.ts'
import { ownerActor } from './actors.ts'
import type { Writer } from '#store/writer.ts'
import { titanEvent } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { recordCompaction } from '#agents/compaction/record.ts'

export function stopTitanInputs({
  writer,
  ids,
  at,
}: {
  writer: Writer
  ids: readonly string[]
  at: string
}) {
  const held = writer.state.cards[TITAN_CARD]?.compaction?.inputs ?? []

  for (const input of held) {
    const stopped = ids.includes(input.id) || input.carried?.some(id => ids.includes(id))

    if (input.route === 'titan' && stopped) {
      recordCompaction({
        writer,
        card: TITAN_CARD,
        at,
        change: {
          kind: 'taken',
          id: input.id,
        },
      })
    }
  }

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
