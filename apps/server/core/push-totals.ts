import { oneDecimal } from './log-line.ts'

const totals = {
  pushes: 0,
  pushMs: 0,
  pushMaxMs: 0,
}

export function recordPush({ ms }: { ms: number }) {
  totals.pushes += 1
  totals.pushMs += ms
  totals.pushMaxMs = Math.max(
    totals.pushMaxMs,
    ms,
  )
}

export function takePushTotals() {
  const taken = {
    pushes: totals.pushes,
    pushMs: oneDecimal({ value: totals.pushMs }),
    pushMaxMs: oneDecimal({ value: totals.pushMaxMs }),
  }
  totals.pushes = 0
  totals.pushMs = 0
  totals.pushMaxMs = 0

  return taken
}
