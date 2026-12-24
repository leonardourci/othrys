import type { Card, WorkerLine } from './model.ts'

const MINUTE_MS = 60_000

export const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS

const MINUTES = /\buntil\s+(\d+)\s*(?:m|min|mins|minutes)?$/i
const ISO_TIME = /\buntil\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)$/i

export function untilTime({
  text,
  declaredAt,
}: {
  text: string
  declaredAt: number
}): number | undefined {
  const line = text.trim()
  const minutes = MINUTES.exec(line)?.[1]
  const time = ISO_TIME.exec(line)?.[1]
  const requested = minutes ? declaredAt + Number(minutes) * MINUTE_MS : Date.parse(time ?? '')

  return Number.isFinite(requested) ? requested : undefined
}

export const waitingUntil = ({ line }: { line: WorkerLine }): number | undefined => untilTime({
  text: line.text,
  declaredAt: Date.parse(line.at),
})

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
  return card.needsYou?.audience === 'owner' || line?.code === 'needs-you'
    || line?.code === 'waiting' && line.text.startsWith('owner:')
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
