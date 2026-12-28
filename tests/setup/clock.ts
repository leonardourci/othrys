import type { Worker } from 'playwright-core'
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

export async function workerClock({
  worker,
  now,
}: {
  worker: Worker
  now: number
}) {
  const original = await worker.evaluateHandle(() => Date.now)
  await worker.evaluate(
    ({ now }) => {
      Date.now = () => now
    },
    { now },
  )

  return {
    restore: async () => {
      await worker.evaluate(
        ({ original }) => {
          Date.now = original
        },
        { original },
      )
      await original.dispose()
    },
  }
}
