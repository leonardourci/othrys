import type { Card, WorkerLine } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import type { Live } from '#core/host-types.ts'
import { titanDir } from '#core/home-migration.ts'
import { log } from '#core/diagnostics.ts'
import { withWriter } from '#core/writer.ts'
import { foldWorkerLog, workerLogPath } from './worker-log.ts'
import { sessionId } from './session-attachments.ts'

const MINUTE_MS = 60_000
const FINAL_REPORT_CODES: WorkerLine['code'][] = [
  'done',
  'needs-you',
  'blocked',
  'waiting',
]

export function waitingUntil({ line }: { line: WorkerLine }): number | undefined {
  const until = /\buntil\s+(.+)$/i.exec(line.text)?.[1]?.trim()
  const minutes = until && /^(\d+)\s*(?:m|min|mins|minutes)?$/i.exec(until)?.[1]
  const requested = minutes ? Date.parse(line.at) + Number(minutes) * MINUTE_MS : Date.parse(until ?? '')

  return Number.isFinite(requested) ? requested : undefined
}

export function currentWorkerLine({ card }: { card: Card }): WorkerLine | undefined {
  const latest = card.workerLog?.latest
  const startedAt = card.turnStartedAt ?? card.launch?.at

  const untimedWait = latest?.code === 'waiting' && waitingUntil({ line: latest }) === undefined

  return latest && (untimedWait || !startedAt || latest.at >= startedAt) ? latest : undefined
}

export function owesReport({ card }: { card: Card }): boolean {
  const parked = card.hold || card.wait || card.queue || taskDone({ card })
    || card.needsYou?.audience === 'owner'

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
