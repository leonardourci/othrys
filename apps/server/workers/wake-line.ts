const WAKE_GAP_MS = 2000
const SETTLE_MS = 500
const FORGET_AFTER_MS = 3 * WAKE_GAP_MS

export const WAKE_ORDER = {
  asked: 0,
  onlyAccount: 1,
  rest: 2,
}

interface Waiting {
  order: number
  since: number
  askedAt: number
}

const line = new Map<string, Waiting>()
let lastWake = -Infinity

function joinLine({
  id,
  order,
  now,
}: {
  id: string
  order: number
  now: number
}): {
  first: boolean
  opensAt: number
} {
  for (const [
    waiting,
    { askedAt },
  ] of line) {
    if (now - askedAt > FORGET_AFTER_MS) {
      line.delete(waiting)
    }
  }

  line.set(
    id,
    {
      order,
      since: line.get(id)?.since ?? now,
      askedAt: now,
    },
  )
  const [head] = [...line].toSorted((
    [
      , left,
    ],
    [
      , right,
    ],
  ) => left.order - right.order || left.since - right.since)
  const arrivals = [...line.values()].map(({ since }) => since)

  return {
    first: head?.[0] === id,
    // The short wait lets everybody who was held back join before the first one is chosen.
    opensAt: Math.max(
      lastWake + WAKE_GAP_MS,
      Math.min(...arrivals) + SETTLE_MS,
    ),
  }
}

export function createWakeLine({ retry }: { retry(): void }) {
  let timer: ReturnType<typeof setTimeout> | undefined

  return {
    mayWake: ({
      id,
      order,
    }: {
      id: string
      order: number
    }): boolean => {
      const now = performance.now()
      const {
        first,
        opensAt,
      } = joinLine({
        id,
        order,
        now,
      })

      if (first && now >= opensAt) {
        lastWake = now
        line.delete(id)

        return true
      }

      timer ??= setTimeout(
        () => {
          timer = undefined
          retry()
        },
        now >= opensAt ? WAKE_GAP_MS : opensAt - now,
      )
      timer.unref()

      return false
    },
  }
}
