import type { Card } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import { waitingCardInput } from './model.ts'
import { sessionId } from './session-attachments.ts'

// A hosted worker of an open task that is between two turns and has no message on its way.
export function freeWorker({
  card,
  live,
}: {
  card: Card
  live: Map<string, Live>
}): boolean {
  if (card.agent?.host !== 'othrys' || card.hidden || taskDone({ card })) {
    return false
  }

  const entry = live.get(sessionId({ agent: card.agent }))
  const messageOnItsWay = !!entry?.untaken.size
    || card.replies?.some(reply => waitingCardInput({ reply }))

  return entry?.activity !== 'working' && !messageOnItsWay
}
