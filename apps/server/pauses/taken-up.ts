import { applyDecision } from '#core/decision.ts'
import type { Writer } from '#core/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { mayRun, messagesWaitForWorker, stoppedByLimit } from './gate.ts'

export function workTakenUp({
  writer,
  card: id,
  pause,
}: {
  writer: Writer
  card: string
  pause?: string
}): void {
  const card = writer.state.cards[id]
  const work = card?.interruptedWork
  const stoppedAgain = pause !== undefined && work?.id !== pause

  if (!work || stoppedAgain || !mayRun({
    state: writer.state,
    card,
    account: null,
  })) {
    return
  }

  // KEEP: no fixed event id, or the second stop by one limit stays: a repeated id is dropped.
  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      cardId: id,
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      change: {
        type: 'task.pause-resumed',
        data: { pause: work.id },
      },
    }),
  })
}

export function dropOldLimitMarks({ writer }: { writer: Writer }): void {
  for (const card of Object.values(writer.state.cards)) {
    const endedNormally = card.sessionActivity === 'finished' && !card.stopCause
    const workWentOn = stoppedByLimit({ card }) && endedNormally && !messagesWaitForWorker({ card })

    if (workWentOn && card.id !== TITAN_CARD) {
      workTakenUp({
        writer,
        card: card.id,
      })
    }
  }
}
