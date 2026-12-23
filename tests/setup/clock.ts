import { onTestFinished, vi } from 'vitest'

// dateOnly fakes only Date, for code that runs real timers alongside, such as a running server.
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

  return { set: ({ at }: { at: string }) => vi.setSystemTime(new Date(at)) }
}
