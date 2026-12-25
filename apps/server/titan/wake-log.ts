import type { TitanEvent, TitanState } from '#store/model.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { reasonLine, triageEvent, type WakeReason, type QuietReason } from './wake-reasons.ts'

function logQuiet({
  titanId,
  seq,
  reason,
  why,
}: {
  titanId: string
  seq?: number
  reason: WakeReason
  why: QuietReason
}): void {
  log({
    operation: 'wake.triage',
    titanId,
    taskId: reason.card,
    eventSeq: seq,
    name: reason.kind,
    status: why,
  })
}

export function wakeReasons({
  titanId,
  state,
  events,
}: {
  titanId: string
  state: TitanState
  events: TitanEvent[]
}): WakeReason[] {
  const seen = new Set<string>()
  const reasons: WakeReason[] = []

  for (const event of events) {
    const triaged = triageEvent({
      state,
      event,
    })

    for (const quiet of triaged.quiet) {
      logQuiet({
        titanId,
        seq: event.seq,
        reason: quiet,
        why: quiet.why,
      })
    }

    for (const reason of triaged.wake) {
      const line = reasonLine({
        state,
        ...reason,
      })

      if (!seen.has(line)) {
        seen.add(line)
        reasons.push(reason)
      }
    }
  }

  return reasons
}
