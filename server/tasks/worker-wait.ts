import type { WorkerLine } from './model.ts'

const MINUTE_MS = 60_000

export const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS

export function waitingUntil({ line }: { line: WorkerLine }): number | undefined {
  const until = /\buntil\s+(.+)$/i.exec(line.text)?.[1]?.trim()
  const minutes = until && /^(\d+)\s*(?:m|min|mins|minutes)?$/i.exec(until)?.[1]
  const requested = minutes ? Date.parse(line.at) + Number(minutes) * MINUTE_MS : Date.parse(until ?? '')

  return Number.isFinite(requested) ? requested : undefined
}

// The time a waiting line lapses: its until time, or the four-hour recheck when that comes first.
export function declaredWaitDeadline({ line }: { line: WorkerLine }): number {
  return Math.min(
    waitingUntil({ line }) ?? Number.POSITIVE_INFINITY,
    Date.parse(line.at) + WAIT_RECHECK_MS,
  )
}
