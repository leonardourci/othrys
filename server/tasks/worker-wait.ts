import type { Card, WorkerLine } from './model.ts'

const MINUTE_MS = 60_000

export const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS

export function untilTime({
  until,
  declaredAt,
}: {
  until: string
  declaredAt: number
}): number | undefined {
  const minutes = /^(\d+)\s*(?:m|min|mins|minutes)?$/i.exec(until)?.[1]
  const requested = minutes ? declaredAt + Number(minutes) * MINUTE_MS : Date.parse(until)

  return Number.isFinite(requested) ? requested : undefined
}

export const declaredUntil = ({ text }: { text: string }) => /\buntil\s+(.+)$/i.exec(text)?.[1]?.trim()

export function waitingUntil({ line }: { line: WorkerLine }): number | undefined {
  const until = declaredUntil({ text: line.text })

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
