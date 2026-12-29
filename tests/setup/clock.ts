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

export async function workerTimers({ worker }: { worker: Worker }) {
  const original = await worker.evaluateHandle(() => ({
    setTimeout,
    clearTimeout,
  }))
  const clock = await worker.evaluateHandle(() => {
    const pending = new Map<number, {
      at: number
      run(): void
    }>()
    let now = 0
    let nextId = 0

    // eslint-disable-next-line othrys/object-params -- The platform owns setTimeout's positional callback and delay.
    const timeout = (
      run: () => void,
      delay = 0,
    ) => {
      const id = ++nextId
      pending.set(
        id,
        {
          at: now + delay,
          run,
        },
      )

      return id
    }

    // eslint-disable-next-line othrys/object-params -- The platform owns clearTimeout's positional timer ID.
    const clear = (id: number) => {
      pending.delete(id)
    }

    Reflect.set(
      self,
      'setTimeout',
      timeout,
    )
    Reflect.set(
      self,
      'clearTimeout',
      clear,
    )

    return {
      pending: () => [...pending.values()].map(timer => timer.at),
      advance: async ({ ms }: { ms: number }) => {
        const end = now + ms

        for (const [
          id,
          timer,
        ] of [...pending].sort((
            first,
            second,
          ) => first[1].at - second[1].at)) {
          if (timer.at <= end && pending.delete(id)) {
            now = timer.at
            timer.run()
            await Promise.resolve()
          }
        }

        now = end
      },
    }
  })

  const restore = async () => {
    await worker.evaluate(
      ({ original }) => {
        Reflect.set(
          self,
          'setTimeout',
          original.setTimeout,
        )
        Reflect.set(
          self,
          'clearTimeout',
          original.clearTimeout,
        )
      },
      { original },
    )
    await clock.dispose()
    await original.dispose()
  }

  return {
    restore,
    pending: () => worker.evaluate(
      clock => clock.pending(),
      clock,
    ),
    advance: ({ ms }: { ms: number }) => worker.evaluate(
      async ({
        clock,
        ms,
      }) => clock.advance({ ms }),
      {
        clock,
        ms,
      },
    ),
  }
}
