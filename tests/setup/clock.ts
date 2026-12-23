import { onTestFinished, vi } from 'vitest'

// dateOnly fakes only Date, so a server running in the test keeps its real timers.
export function useFakeClock({
  now,
  dateOnly = false,
}: {
  now?: string
  dateOnly?: boolean
} = {}) {
  vi.useFakeTimers({
    now: now === undefined ? undefined : new Date(now),
    ...dateOnly ? { toFake: ['Date'] } : {},
  })
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

export function moveClock({ to }: { to: string }) {
  vi.setSystemTime(new Date(to))
}
