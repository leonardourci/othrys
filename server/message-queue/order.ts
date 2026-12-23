import type { Card } from '#tasks/model.ts'
import { waitingCardInput, type Reply } from '#workers/model.ts'

// The page reads a task's queue through this file, so it imports nothing that only runs in Node.
const ranked =<T extends { id: string }>({
  items,
  order,
}: {
  items: T[]
  order: string[]
}) => items.map((
  item,
  index,
) => ({
  item,
  index,
}))
  .sort((
    a,
    b,
  ) => {
    const at = ({ id }: { id: string }) => {
      const index = order.indexOf(id)

      return index < 0 ? order.length : index
    }

    return at(a.item) - at(b.item) || a.index - b.index
  })
  .map(({ item }) => item)

export const QUEUE_REMOVED = 'removed from the queue'

// The owner took it out of the queue; nothing else that ends a queued message hides it.
export const removedFromQueue = ({ reply }: { reply?: Reply }) =>
  reply?.state === 'failed' && reply.detail === QUEUE_REMOVED

export function queuedCardReplies({ card }: { card: Card }): Reply[] {
  return ranked({
    items: (card.replies ?? [])
      .filter(reply => reply.worker?.afterTurn && waitingCardInput({ reply })),
    order: card.messageQueue?.order ?? [],
  })
}
