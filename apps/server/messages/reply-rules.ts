import { isDeepStrictEqual } from 'node:util'
import type { TitanState, Decision } from '#store/model.ts'
import type { Writer } from '#store/writer.ts'
import type { RepliedEvent } from '#tasks/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { applyDecision, decided } from '#store/decision.ts'
import { waitingCardInput, type AgentConfig } from '#workers/model.ts'

export function decideReply({
  state,
  ref,
  data,
  meta,
}: {
  state: TitanState
  ref: string
  data: RepliedEvent['data']
  meta: Meta
}): Decision {
  const card = findCard({
    state,
    ref,
  })

  return decided({
    state,
    meta,
    event: {
      ...base({
        state,
        meta,
        cardId: card.id,
      }),
      type: 'card.replied',
      data,
    },
  })
}

export function moveWaitingInputs({
  writer,
  card: id,
  agent,
  once,
  meta,
}: {
  writer: Writer
  card: string
  agent: AgentConfig
  once?: boolean
  meta: Meta
}): void {
  const replies = writer.state.cards[id]?.replies ?? []

  const movable = replies.filter(reply => waitingCardInput({ reply }) && !isDeepStrictEqual(
    reply.worker?.agent,
    agent,
  ))

  for (const reply of movable) {
    applyDecision({
      writer,
      decision: decideReply({
        state: writer.state,
        ref: id,
        data: {
          reply: reply.id,
          state: 'queued',
          route: 'othrys',
          worker: {
            ...reply.worker!,
            agent,
            once,
          },
        },
        meta: {
          actor: meta.actor,
          at: meta.at,
        },
      }),
    })
  }
}
