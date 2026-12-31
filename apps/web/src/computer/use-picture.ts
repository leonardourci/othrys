import { useEffect, useState } from 'react'
import { pictureSource } from './addresses.ts'

const BETWEEN_PICTURES_MS = 400
const NO_PICTURE = 404

export type Seen = {
  address: string
} | {
  missing: 'locked' | 'none'
}

const waitFor = ({
  signal,
  begin,
}: {
  signal: AbortSignal
  begin({
    done,
    over,
  }: {
    done(): void
    over: AbortSignal
  }): void
}) => new Promise<void>(resolve => {
  const waiting = new AbortController()

  const done = () => {
    waiting.abort()
    resolve()
  }

  if (signal.aborted) {
    done()

    return
  }

  signal.addEventListener(
    'abort',
    done,
    { signal: waiting.signal },
  )
  begin({
    done,
    over: waiting.signal,
  })
})

const pause = ({
  ms,
  signal,
}: {
  ms: number
  signal: AbortSignal
}) => waitFor({
  signal,
  begin: ({
    done,
    over,
  }) => {
    const timer = setTimeout(
      done,
      ms,
    )
    over.addEventListener(
      'abort',
      () => clearTimeout(timer),
    )
  },
})

const shownAgain = ({ signal }: { signal: AbortSignal }) => waitFor({
  signal,
  begin: ({
    done,
    over,
  }) => {
    if (!document.hidden) {
      done()

      return
    }

    document.addEventListener(
      'visibilitychange',
      done,
      { signal: over },
    )
  },
})

async function look({
  signal,
  ...place
}: {
  titanId: string
  task: string
  signal: AbortSignal
}): Promise<Seen> {
  const response = await fetch(
    pictureSource(place),
    {
      signal,
      cache: 'no-store',
    },
  )

  if (response.ok) {
    return { address: URL.createObjectURL(await response.blob()) }
  }

  return response.status === NO_PICTURE ? await response.json() as Seen : { missing: 'none' }
}

// KEEP: The newest picture only: it takes the place of the last one, which is let go at once, and nothing stands in for a missing one.
export function usePicture({
  titanId,
  task,
  watched,
}: {
  titanId: string
  task: string
  watched: boolean
}): Seen | undefined {
  const [
    seen,
    setSeen,
  ] = useState<Seen>()
  useEffect(
    () => {
      if (!watched) {
        return
      }

      const controller = new AbortController()
      const { signal } = controller

      const follow = async () => {
        while (!signal.aborted) {
          const next = await look({
            titanId,
            task,
            signal,
          }).catch((): Seen => ({ missing: 'none' }))

          if (signal.aborted) {
            if ('address' in next) {
              URL.revokeObjectURL(next.address)
            }

            return
          }

          setSeen(next)
          await pause({
            ms: BETWEEN_PICTURES_MS,
            signal,
          })
          await shownAgain({ signal })
        }
      }

      void follow()

      return () => {
        controller.abort()
        setSeen(undefined)
      }
    },
    [
      titanId,
      task,
      watched,
    ],
  )
  useEffect(
    () => () => {
      if (seen && 'address' in seen) {
        URL.revokeObjectURL(seen.address)
      }
    },
    [seen],
  )

  return seen
}
