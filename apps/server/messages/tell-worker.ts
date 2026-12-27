import { log } from '#diagnostics/diagnostics.ts'
import type { Card } from '#tasks/model.ts'
import { OTHRYS_ACTOR } from '#titan/actors.ts'
import { sendReply } from './reply.ts'

// News from Othrys itself for the worker of a task. The same id is delivered once, also after a restart.
// Answers whether the message was taken.
export async function tellWorker({
  titanId,
  card,
  text,
  id,
  operation,
}: {
  titanId: string
  card: Card
  text: string
  id: string
  operation: string
}): Promise<boolean> {
  const session = card.sessionIds?.[0]

  if (!session) {
    return false
  }

  try {
    await sendReply({
      titanId,
      request: {
        card: card.id,
        expectedSession: session,
        text,
        actor: OTHRYS_ACTOR,
        id,
      },
    })

    return true
  } catch (error) {
    // A worker that cannot take it leaves the change on the card, where Titan reads it.
    log({
      level: 'warn',
      operation,
      titanId,
      taskId: card.id,
      error,
    })

    return false
  }
}
