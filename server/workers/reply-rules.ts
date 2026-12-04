import type { TitanState, Decision } from '#core/model.ts'
import type { RepliedEvent } from '#tasks/model.ts'
import { base, type Meta } from '#core/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { decided } from '#core/decision.ts'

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
