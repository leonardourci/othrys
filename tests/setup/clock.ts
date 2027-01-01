import type { Page, Worker } from 'playwright-core'
import { onTestFinished, vi } from 'vitest'

export function useFakeClock({
  now,
  dateOnly = false,
}: {
  now?: string
  dateOnly?: boolean
} = {}) {
  vi.useFakeTimers({
    ...(now === undefined ? {} : { now: new Date(now) }),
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

// KEEP: Playwright's setFixedTime dates its call with this process's Date. Beside useFakeClock its clock then jumps to the
// real date, and a jump of 25 to 50 days stops every timer of the page.
export async function freezePageDate({
  page,
  at,
}: {
  page: Page
  at: string
}) {
  const freeze = ({ now }: { now: number }) => {
    globalThis.Date = class extends Date {
      // eslint-disable-next-line othrys/object-params -- The platform owns the Date constructor's positional arguments.
      constructor(...args: unknown[]) {
        super(...(args.length ? args : [now]) as [number])
      }

      static now() {
        return now
      }
    } as DateConstructor
  }

  const moment = { now: Date.parse(at) }
  await page.addInitScript(
    freeze,
    moment,
  )
  await page.evaluate(
    freeze,
    moment,
  )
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
