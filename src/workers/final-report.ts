import type { Card, WorkerLine } from '#tasks/model.ts'
import { ownerGates } from '#tasks/owner-gates.ts'
import { openAsks } from '#tasks/ask-state.ts'
import { taskDone } from '#tasks/select.ts'
import type { Live } from '#app/host-types.ts'
import { titanDir } from '#app/home-migration.ts'
import { log } from '#app/diagnostics.ts'
import { withWriter } from '#app/writer.ts'
import { foldWorkerLog, workerLogPath } from './worker-log.ts'
import { sessionId } from './session-attachments.ts'

const FINAL_REPORT_CODES: WorkerLine['code'][] = [
  'done',
  'needs-you',
  'blocked',
]

// A worker that ends its turn now owes Titan a worker.log line: nothing parks it, nobody owes it an answer, and it has not reported this turn.
export function owesReport({ card }: { card: Card }): boolean {
  const parked = card.hold || card.wait || card.queue || taskDone({ card })

  if (parked || ownerGates({ card }).length || openAsks({ card }).length) {
    return false
  }

  const latest = card.workerLog?.latest

  if (!latest) {
    return true
  }

  if (latest.code === 'waiting') {
    return false
  }

  const reportedThisTurn = !card.turnStartedAt || latest.at >= card.turnStartedAt

  return !(FINAL_REPORT_CODES.includes(latest.code) && reportedThisTurn)
}

// What a hosted worker hears once when it ends a turn it owes a report for; nothing when it owes none or the owner messaged it this turn.
export async function reportReminder({
  titanId,
  task,
  live,
}: {
  titanId: string
  task: string
  live: Map<string, Live>
}): Promise<string | undefined> {
  try {
    // The line the worker wrote just before stopping may not be folded yet, so the check reads the file first.
    const card = await withWriter({
      titanId,
      fn: ({ writer }) => {
        let more = true

        while (more) {
          more = foldWorkerLog({
            writer,
            task,
          })
        }

        return writer.state.cards[task]
      },
    })

    if (!card?.agent) {
      return undefined
    }

    const ownerTurn = live.get(sessionId({ agent: card.agent }))?.ownerTurn

    if (ownerTurn || !owesReport({ card })) {
      return undefined
    }

    const path = workerLogPath({
      titanFolder: titanDir({ titanId }),
      task,
      recorded: card.workerLogDir,
    })

    return `<othrys-wake>You are ending your turn without a final line in ${path}. If the work is not finished, keep going. Otherwise append one line now: done: <summary>, needs-you: <question>, blocked: <why>, or waiting: <what> [until <ISO time or minutes>].</othrys-wake>`
  } catch (error) {
    // A failed check lets the turn end; the stopped-worker stall still wakes Titan.
    log({
      level: 'warn',
      operation: 'report reminder',
      titanId,
      taskId: task,
      error,
    })

    return undefined
  }
}
