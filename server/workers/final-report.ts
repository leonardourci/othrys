import type { Card, WorkerLine } from '#tasks/model.ts'
import { ownerGates } from '#tasks/owner-gates.ts'
import { openAsks } from '#tasks/ask-state.ts'
import { taskDone } from '#tasks/select.ts'
import type { Live } from '#core/host-types.ts'
import { titanDir } from '#core/home-migration.ts'
import { log } from '#core/diagnostics.ts'
import { withWriter } from '#core/writer.ts'
import { foldWorkerLog, workerLogPath } from './worker-log.ts'
import { sessionId } from './session-attachments.ts'
import { pendingPermissions } from './permission-rules.ts'
import { answeredRequestId } from './steering.ts'

const FINAL_REPORT_CODES: WorkerLine['code'][] = [
  'done',
  'needs-you',
  'blocked',
]

export function owesReport({ card }: { card: Card }): boolean {
  const parked = card.hold || card.wait || card.queue || taskDone({ card })

  const waitingForOwner = ownerGates({ card }).length || pendingPermissions({ card }).length

  if (parked || waitingForOwner || openAsks({ card }).length) {
    return false
  }

  const latest = card.workerLog?.latest

  if (!latest) {
    return true
  }

  if (latest.code === 'waiting') {
    return false
  }

  const lineIsFromThisTurn = !card.turnStartedAt || latest.at >= card.turnStartedAt
  const isReply = latest.code === 'reply' && answeredRequestId({ text: latest.text }) !== undefined
  const hasFinalReport = lineIsFromThisTurn && (isReply || FINAL_REPORT_CODES.includes(latest.code))

  return !hasFinalReport
}

export async function reportReminder({
  task,
  entry,
}: {
  task: string
  entry?: Live
}): Promise<string | undefined> {
  if (!entry?.owner || entry.stopping || entry.turnHasOwnerInput) {
    return undefined
  }

  const { titanId } = entry.owner

  try {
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

    const owner = entry.owner

    if (!card?.agent || owner?.titanId !== titanId) {
      return undefined
    }

    const assignedWorker = owner.live.get(sessionId({ agent: card.agent }))

    if (assignedWorker !== entry) {
      return undefined
    }

    if (entry.stopping || entry.turnHasOwnerInput || !owesReport({ card })) {
      return undefined
    }

    const path = workerLogPath({
      titanFolder: titanDir({ titanId }),
      task,
      recorded: card.workerLogDir,
    })

    return `<othrys-wake>You are ending your turn without a final line in ${path}. Before ending, append one line that describes the task's current state: done: <summary>, needs-you: <question>, blocked: <why>, or waiting: <what> [until <ISO time or minutes>].</othrys-wake>`
  } catch (error) {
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
