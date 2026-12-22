import { onTestFinished, vi } from 'vitest'

export function useFakeClock({ now }: { now?: string } = {}) {
  vi.useFakeTimers({ now: now === undefined ? undefined : new Date(now) })
  onTestFinished(() => {
    vi.useRealTimers()
  })
}
