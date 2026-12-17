import type { WorkerLine } from './model.ts'

const MINUTE_MS = 60_000

export const WAIT_RECHECK_MS = 4 * 60 * MINUTE_MS

// An until time is an ISO time or whole minutes after the line; undefined when it is neither.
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

export function waitingUntil({ line }: { line: WorkerLine }): number | undefined {
  const until = /\buntil\s+(.+)$/i.exec(line.text)?.[1]?.trim()

  return until ? untilTime({
    until,
    declaredAt: Date.parse(line.at),
  }) : undefined
}

export function declaredWaitDeadline({ line }: { line: WorkerLine }): number {
  return Math.min(
    waitingUntil({ line }) ?? Number.POSITIVE_INFINITY,
    Date.parse(line.at) + WAIT_RECHECK_MS,
  )
}
