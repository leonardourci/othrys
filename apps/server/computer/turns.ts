export function windowTurns() {
  const holders = new Map<number, string>()
  let freed = Promise.withResolvers<void>()

  const free = ({ by }: { by: string }) => {
    for (const [
      window,
      holder,
    ] of holders) {
      if (holder === by) {
        holders.delete(window)
      }
    }

    freed.resolve()
    freed = Promise.withResolvers<void>()
  }

  const take = ({
    window,
    by,
  }: {
    window: number
    by: string
  }): boolean => {
    const holder = holders.get(window)

    if (holder !== undefined && holder !== by) {
      return false
    }

    if (holder === undefined) {
      free({ by })
      holders.set(
        window,
        by,
      )
    }

    return true
  }

  return {
    free,
    take,
    holderOf: ({ window }: { window: number }) => holders.get(window),
    async takeWithin({
      window,
      by,
      ms,
      gone = () => false,
    }: {
      window: number
      by: string
      ms: number
      gone?(): boolean
    }): Promise<boolean> {
      const timeout = AbortSignal.timeout(ms)
      const over = new Promise<void>(resolve => timeout.addEventListener(
        'abort',
        () => resolve(),
        { once: true },
      ))

      // KEEP: Who is gone never takes the window, also when it becomes free at that very moment.
      while (!gone()) {
        const taken = take({
          window,
          by,
        })

        if (taken || timeout.aborted) {
          return taken
        }

        await Promise.race([
          freed.promise,
          over,
        ])
      }

      return false
    },
  }
}

// KEEP: macOS sends keys to an app, not to one of its windows, so calls into the same app follow each other.
export function oneAtATime() {
  const last = new Map<string | number, Promise<unknown>>()

  return async <Result>({
    key,
    run,
  }: {
    key: string | number
    run(): Promise<Result>
  }): Promise<Result> => {
    const before = last.get(key)
    const current = (async () => {
      await before?.catch(() => undefined)

      return await run()
    })()
    last.set(
      key,
      current,
    )

    try {
      return await current
    } finally {
      if (last.get(key) === current) {
        last.delete(key)
      }
    }
  }
}
