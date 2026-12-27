import type { Writer } from '#store/writer.ts'
import type { Card } from '#tasks/model.ts'
import type { SteeringMessage } from './model.ts'
import { applyDecision } from '#store/decision.ts'
import { ownerActor } from '#titan/actors.ts'
import { recordSteeringAttempt } from '#messages/inbox.ts'
import { decideReply } from '#messages/reply-rules.ts'
import { steeringClaim } from '#messages/steering.ts'
import { randomUUID } from 'node:crypto'

// The owner's own steering the agent has not read; Titan's and Othrys's steering is not the owner's to cancel.
export const unreadOwnerSteering = ({ card }: { card: Card }) => (card.steering ?? [])
  .filter(message => !message.ack && !message.stopped && ownerActor({ actor: message.source }))

export function stopWorkerInputs({
  writer,
  card,
  ids,
  at,
}: {
  writer: Writer
  card: Card
  ids: readonly string[]
  at: string
}) {
  const stopped = unreadOwnerSteering({ card }).filter(message => ids.includes(message.id))
  const waiting = (card.steering ?? []).filter(message => !message.ack && !message.stopped
    && ids.includes(message.id) && !stopped.includes(message))
  closeSteering({
    writer,
    card,
    messages: stopped,
    at,
  })
  backInLine({
    writer,
    card,
    messages: waiting,
    at,
  })
}

const NOT_HEARD = 'the worker was stopped before it heard this message, and hears it with the next one'

// Handing a message over marked it as delivered, but the worker did not take it.
function backInLine({
  writer,
  card,
  messages,
  at,
}: {
  writer: Writer
  card: Card
  messages: readonly SteeringMessage[]
  at: string
}): void {
  const claim = steeringClaim({ card })
  const meta = {
    actor: 'othrys',
    at,
  }

  for (const message of messages) {
    if (claim) {
      recordSteeringAttempt({
        writer,
        ref: card.id,
        id: message.id,
        attempt: {
          id: randomUUID(),
          claim,
          at,
          actor: 'othrys',
          result: 'failed',
          detail: NOT_HEARD,
        },
        meta,
      })
    }

    if (message.reply) {
      applyDecision({
        writer,
        decision: decideReply({
          state: writer.state,
          ref: card.id,
          data: {
            reply: message.reply,
            state: 'queued',
            route: 'othrys',
            detail: NOT_HEARD,
          },
          meta,
        }),
      })
    }
  }
}

export function closeSteering({
  writer,
  card,
  messages,
  at,
}: {
  writer: Writer
  card: Card
  messages: readonly SteeringMessage[]
  at: string
}) {
  if (!messages.length) {
    return
  }

  writer.append({
    event: {
      v: 1,
      seq: writer.state.seq + 1,
      id: `stop:${card.id}:${writer.state.seq}`,
      cardId: card.id,
      actor: 'othrys',
      at,
      type: 'task.steering.stopped',
      data: { messages: messages.map(message => message.id) },
    },
  })

  for (const message of messages) {
    const reply = card.replies?.find(reply => reply.id === message.reply)

    if (reply) {
      applyDecision({
        writer,
        decision: decideReply({
          state: writer.state,
          ref: card.id,
          data: {
            reply: reply.id,
            state: 'failed',
            route: 'othrys',
            detail: 'stopped',
          },
          meta: {
            actor: 'othrys',
            at,
          },
        }),
      })
    }
  }
}
