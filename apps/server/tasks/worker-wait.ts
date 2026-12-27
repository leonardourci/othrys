import type { Card, WorkerLine } from './model.ts'

const MINUTE_MS = 60_000

export const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS

const MINUTES = /^(\d+)\s*(?:m|min|mins|minutes)?$/i
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i

export function untilTime({
  until,
  declaredAt,
}: {
  until: string
  declaredAt: number
}): number | undefined {
  const value = until.trim()
  const minutes = MINUTES.exec(value)?.[1]
  const time = ISO_TIME.exec(value)?.[0]
  const requested = minutes ? declaredAt + Number(minutes) * MINUTE_MS : Date.parse(time ?? '')

  return Number.isFinite(new Date(requested).getTime()) ? requested : undefined
}

export function waitingUntil({ line }: { line: WorkerLine }): number | undefined {
  const until = /.*\buntil\s+(.+)$/i.exec(line.text)?.[1]

  return until ? untilTime({
    until,
    declaredAt: Date.parse(line.at),
  }) : undefined
}

export function declaredWaitDeadline({ line }: { line: WorkerLine }): number {
  return waitingUntil({ line }) ?? Date.parse(line.at) + WAIT_RECHECK_MS
}

export function waitingOnOwner({
  card,
  line = card.workerLog?.latest,
}: {
  card: Pick<Card, 'needsYou' | 'workerLog'>
  line?: WorkerLine
}): boolean {
  const timedWorkerWait = line?.code === 'waiting' && waitingUntil({ line }) !== undefined
  const heldByWorkerQuestion = card.needsYou?.audience === 'titan' && !timedWorkerWait
  const waitsForOwnerLine = line?.code === 'waiting' && line.text.startsWith('owner:')

  return card.needsYou?.audience === 'owner'
    || heldByWorkerQuestion
    || line?.code === 'needs-you'
    || waitsForOwnerLine
}

export function waitClockText({
  line,
  now,
}: {
  line?: WorkerLine
  now: number
}): string {
  const current = `Current UTC: ${new Date(now).toISOString()}.`

  if (line?.code !== 'waiting') {
    return `${current} Waiting deadline: none.`
  }

  const deadline = declaredWaitDeadline({ line })
  const passed = now >= deadline ? 'passed' : 'not passed'

  return `${current} Waiting deadline: ${new Date(deadline).toISOString()} (${passed}).`
}
