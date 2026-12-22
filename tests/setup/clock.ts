import { onTestFinished, vi } from 'vitest'

// Tests fake time only here, so each fake clock starts the same way and real timers return when the test ends.
export function useFakeClock({ now }: { now?: string } = {}) {
  vi.useFakeTimers({ now: now === undefined ? undefined : new Date(now) })
  onTestFinished(() => vi.useRealTimers())
}
