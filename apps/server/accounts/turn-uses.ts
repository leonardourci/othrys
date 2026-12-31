import { commentsOnDrawing } from '#chat/comment-message.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { TITAN_ACTOR } from '#titan/actors.ts'
import type { AgentSession } from '#workers/model.ts'

export const TURN_USES = [
  'drawing',
  'computer',
] as const
export type TurnUse = (typeof TURN_USES)[number]

function tookCommentOnDrawing({
  card,
  turnStartedAt,
}: {
  card?: Card
  turnStartedAt: string
}): boolean {
  return (card?.replies ?? []).some(reply => {
    const takenThisTurn = reply.state === 'delivered' && reply.turnStartedAt === turnStartedAt

    return takenThisTurn && commentsOnDrawing({ text: reply.text ?? '' })
  })
}

function putUpDrawing({
  state,
  card,
  turnStartedAt,
}: {
  state: TitanState
  card?: Card
  turnStartedAt: string
}): boolean {
  const actor = card ? `worker:${card.id}` : TITAN_ACTOR

  return Object.values(state.cards)
    .flatMap(({ drawings = [] }) => drawings)
    .flatMap(({ versions }) => versions)
    .some(version => version.by === actor && version.at >= turnStartedAt)
}

// Whether the turn controlled the computer shows only in its transcript, so the spend ledger adds that.
export function turnUses({
  state,
  session: { turnStartedAt },
  card,
}: {
  state: TitanState
  session: AgentSession
  // The session's task; Titan's own session has none.
  card?: Card
}): TurnUse[] {
  if (!turnStartedAt) {
    return []
  }

  const forDrawing = tookCommentOnDrawing({
    card,
    turnStartedAt,
  }) || putUpDrawing({
    state,
    card,
    turnStartedAt,
  })

  return forDrawing ? ['drawing'] : []
}
