import { onTestFinished, vi } from 'vitest'

export function useFakeClock({
  now,
  dateOnly = false,
}: {
  now?: string
  dateOnly?: boolean
} = {}) {
  vi.useFakeTimers({
    now: now === undefined ? undefined : new Date(now),
    ...(dateOnly ? { toFake: ['Date'] } : {}),
  })
  onTestFinished(() => {
    vi.useRealTimers()
  })

  return {
    set: ({ at }: { at: string }) => vi.setSystemTime(new Date(at)),
    advance: ({ ms }: { ms: number }) => vi.advanceTimersByTime(ms),
  }
}
