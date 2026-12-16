import { oneDecimal } from './log-line.ts'

const totals = {
  pushes: 0,
  pushMs: 0,
  pushMaxMs: 0,
  homePublishes: 0,
  homePublishMs: 0,
  homePublishMaxMs: 0,
}

export function recordHomePublish({ ms }: { ms: number }) {
  totals.homePublishes += 1
  totals.homePublishMs += ms
  totals.homePublishMaxMs = Math.max(
    totals.homePublishMaxMs,
    ms,
  )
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
    homePublishes: totals.homePublishes,
    homePublishMs: oneDecimal({ value: totals.homePublishMs }),
    homePublishMaxMs: oneDecimal({ value: totals.homePublishMaxMs }),
  }
  totals.pushes = 0
  totals.pushMs = 0
  totals.pushMaxMs = 0
  totals.homePublishes = 0
  totals.homePublishMs = 0
  totals.homePublishMaxMs = 0

  return taken
}
