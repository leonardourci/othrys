import type { Writer } from '#core/writer.ts'
import type { Card } from '#tasks/model.ts'
import type { SteeringMessage } from './model.ts'
import { applyDecision } from '#core/decision.ts'
import { ownerActor } from '#core/actors.ts'
import { decideReply } from './reply-rules.ts'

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
  closeSteering({
    writer,
    card,
    messages: unreadOwnerSteering({ card }).filter(message => ids.includes(message.id)),
    at,
  })
}

// Closes messages the agent never read: they are not delivered, and an owner's reply among them fails.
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
