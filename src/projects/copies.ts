import { workerQueue } from '#workers/queue.ts'
import { handoffPending } from '#workers/handoff-checkout.ts'
import type { Card } from '#tasks/model.ts'
import { loadTitan } from '#app/store.ts'
import { settleCopy } from './copy-settle.ts'
import { trimPool } from './copy-pool.ts'
import { doneSince } from '#tasks/delivery/model.ts'

// A kept copy is checked again only when asked, such as once at server start, so its work may have landed since.
export const settles = ({
  card,
  kept = false,
}: {
  card: Card
  kept?: boolean
}) => {
  const unsettled = card.copy?.state === 'active' || (kept && card.copy?.state === 'flagged')

  return Boolean(doneSince({ card })) && unsettled && (card.sessionActivity ?? card.activity) !== 'working'
}

export async function settleDone({
  titanId,
  kept = false,
  at = new Date().toISOString(),
}: {
  titanId: string
  kept?: boolean
  at?: string
}): Promise<number> {
  const state = loadTitan({ titanId }).state

  const due = Object.values(state.cards).filter(card => {
    if (!settles({
      card,
      kept,
    })) {
      return false
    }

    const queued = workerQueue({
      state,
      session: card.sessionIds?.[0] ?? '',
    }).length > 0

    // An unresolved handoff refuses settlement until restart recovery, so it must not stop the other copies settling.
    return !queued && !handoffPending({
      titanId,
      task: card.id,
    })
  })

  for (const card of due) {
    await settleCopy({
      titanId,
      ref: card.id,
      meta: {
        actor: 'othrys',
        at,
      },
    })
  }

  await trimPool({ titanId })

  return due.length
}
