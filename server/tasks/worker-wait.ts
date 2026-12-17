import type { WorkerLine } from './model.ts'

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
  return Math.min(
    waitingUntil({ line }) ?? Number.POSITIVE_INFINITY,
    Date.parse(line.at) + WAIT_RECHECK_MS,
  )
}
