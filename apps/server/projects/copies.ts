import { workerQueue } from '#workers/queue.ts'
import { handoffPending } from '#workers/handoff-checkout.ts'
import type { Card } from '#tasks/model.ts'
import { loadTitan } from '#store/store.ts'
import { finishRemovals } from './copy-check.ts'
import { settleCopy } from './copy-settle.ts'
import { copiesDir, trimPool } from './copy-pool.ts'
import { doneSince } from '#tasks/delivery/model.ts'
import { searchLinksOnce } from '#tasks/leftovers.ts'
import { quietRunner } from '#tasks/run-quietly.ts'
import { log } from '#diagnostics/diagnostics.ts'

export const settles = ({
  card,
  recheckKeptCopies = false,
}: {
  card: Card
  recheckKeptCopies?: boolean
}) => {
  const unsettled = card.copy?.state === 'active' || (recheckKeptCopies && card.copy?.state === 'flagged')

  return Boolean(doneSince({ card })) && unsettled && (card.sessionActivity ?? card.activity) !== 'working'
}

export async function settleDone({
  titanId,
  recheckKeptCopies = false,
  at = new Date().toISOString(),
  active,
}: {
  titanId: string
  recheckKeptCopies?: boolean
  at?: string
  active(): boolean
}): Promise<number> {
  if (recheckKeptCopies) {
    await finishRemovals({
      folder: copiesDir(),
      active,
    })
  }

  const state = loadTitan({ titanId }).state

  const due = Object.values(state.cards).filter(card => {
    if (!settles({
      card,
      recheckKeptCopies,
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

  const linksTo = searchLinksOnce({ runQuietly: quietRunner() })

  for (const card of due) {
    if (!active()) {
      return due.length
    }

    try {
      await settleCopy({
        titanId,
        ref: card.id,
        meta: {
          actor: 'othrys',
          at,
        },
        linksTo,
      })
    } catch (error) {
      log({
        level: 'error',
        operation: `settling copy for task ${card.id}`,
        error,
        titanId,
        eventSeq: state.seq,
      })
    }
  }

  await trimPool({
    titanId,
    active,
    linksTo,
  })

  return due.length
}
