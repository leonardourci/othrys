import type { Card } from '#tasks/model.ts'
import { completedOutcome, type OutcomeEvent } from './model.ts'

export function applyOutcome({
  card,
  event,
}: {
  card: Card
  event: OutcomeEvent
}): void {
  const after = event.data.after
  const hasTaskOutcome = completedOutcome({ outcome: after })

  if (!after || !hasTaskOutcome) {
    delete card.outcome
    delete card.doneAt
    delete card.keepDone

    if (card.expired) {
      delete card.hidden
      delete card.expired
    }

    return
  }

  const sameOutcome = card.outcome?.state === after.state
  card.outcome = after
  card.needsYou = null

  if (!sameOutcome || !card.doneAt) {
    card.doneAt = event.at
    delete card.keepDone
  }

  for (const message of card.steering ?? []) {
    if (!message.ack) {
      message.stopped = true
    }
  }
}
