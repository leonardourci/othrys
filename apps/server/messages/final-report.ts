import type { Card, WorkerLine } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import { titanDir } from '#store/home-migration.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { withWriter } from '#store/writer.ts'
import { foldWorkerLog, workerLogPath } from './worker-log.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { waitingUntil } from '#tasks/worker-wait.ts'
import { isParked } from '#tasks/card-status.ts'

const FINAL_REPORT_CODES: WorkerLine['code'][] = [
  'done',
  'needs-you',
  'blocked',
  'waiting',
]

export function currentWorkerLine({ card }: { card: Card }): WorkerLine | undefined {
  const latest = card.workerLog?.latest
  const startedAt = card.turnStartedAt ?? card.launch?.at

  const untimedWait = latest?.code === 'waiting' && waitingUntil({ line: latest }) === undefined

  return latest && (untimedWait || !startedAt || latest.at >= startedAt) ? latest : undefined
}

export function owesReport({ card }: { card: Card }): boolean {
  const parked = isParked({ card }) || taskDone({ card })

  if (parked) {
    return false
  }

  const latest = currentWorkerLine({ card })

  if (!latest) {
    return true
  }

  const hasFinalReport = FINAL_REPORT_CODES.includes(latest.code)

  return !hasFinalReport
}

export async function reportReminder({
  task,
  entry,
}: {
  task: string
  entry?: Live
}): Promise<string | undefined> {
  if (!entry?.owner || entry.stopping) {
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

    if (entry.stopping || !owesReport({ card })) {
      return undefined
    }

    const path = workerLogPath({
      titanFolder: titanDir({ titanId }),
      task,
      recorded: card.workerLogDir,
    })

    return `<othrys-wake>You are ending your turn without a final line in ${path}. Before ending, report the task's current state with othrys task status <done|needs-you|blocked> "<text>" --about <decision|learning|next|update>, or othrys task status waiting "<what>" [--until <ISO time or minutes>]. needs-you is only for what the owner alone can decide or do; a question for Titan is othrys task reply "<question>" --about <kind>, followed by othrys task status waiting "Titan: <what>".</othrys-wake>`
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
