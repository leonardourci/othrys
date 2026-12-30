import type { TitanState, Decision } from '#store/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { findCard, checkRevision } from './push-rules.ts'
import { listArrangement } from './order.ts'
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

  if (!arrangement) {
    return { skipped: 'unchanged' }
  }

  checkRevision({
    card,
    ifRevision: meta.ifRevision,
  })
  const {
    ranks,
    arrangedBefore,
  } = arrangement

  return {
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
        arrangedBefore,
      },
    },
  }
}
