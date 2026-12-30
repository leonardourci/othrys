import type { TitanState, Decision } from '#store/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { decided } from '#store/decision.ts'
import { findCard, checkRevision } from './push-rules.ts'
import { rankOf } from './select.ts'
import { taskRank, listArrangement } from './order.ts'
import { TITAN_CARD } from '#titan/identity.ts'

export function reorderTask({
  state,
  ref,
  before,
  saved,
  meta,
}: {
  state: TitanState
  ref: string
  before?: string
  saved?: boolean
  meta: Meta
}): Decision {
  const card = findCard({
    state,
    ref,
  })
  const arrangement = listArrangement({
    state,
    card,
    before,
    saved,
  })

  if (saved && !arrangement) {
    return { skipped: 'unchanged' }
  }

  if (arrangement) {
    const {
      ranks,
      arrangedBefore,
    } = arrangement
    checkRevision({
      card,
      ifRevision: meta.ifRevision,
    })

    return Object.keys(ranks).length ? {
      event: {
        ...base({
          state,
          meta,
          cardId: TITAN_CARD,
        }),
        type: 'titan.task-order-migrated',
        data: {
          ranks,
          before: Object.fromEntries(Object.keys(ranks).map(id => [
            id,
            state.cards[id]!.rank ?? null,
          ])),
          ...(arrangedBefore ? { arrangedBefore } : {}),
        },
      },
    } : { skipped: 'unchanged' }
  }

  const rank = taskRank({
    state,
    card,
    before,
  })

  if (rank === rankOf({ card })) {
    return { skipped: 'unchanged' }
  }

  return decided({
    state,
    meta,
    event: {
      ...base({
        state,
        meta,
        cardId: card.id,
      }),
      type: 'task.edited',
      data: {
        key: card.key,
        rank,
        before: { rank: card.rank ?? null },
      },
    },
  })
}
