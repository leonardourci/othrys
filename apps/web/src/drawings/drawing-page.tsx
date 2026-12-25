import { useEffect, useRef } from 'react'

const LOCKED_IN = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox'

const scrollOf = ({ data }: { data: unknown }) => {
  const scroll = (data as {
    othrysScroll?: {
      x?: unknown
      y?: unknown
    }
  } | null)?.othrysScroll

  return typeof scroll?.x === 'number' && typeof scroll.y === 'number' ? {
    x: scroll.x,
    y: scroll.y,
  } : undefined
}

export function DrawingPage({
  title,
  address,
  className = '',
  still = false,
}: {
  title: string
  address: string
  className?: string
  still?: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const place = useRef({
    x: 0,
    y: 0,
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'message',
        ({
          source,
          data,
        }) => {
          const scroll = source === frame.current?.contentWindow ? scrollOf({ data }) : undefined

          if (scroll) {
            place.current = scroll
          }
        },
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )

  return (
    <iframe
      ref={frame}
      src={address}
      aria-label={title}
      sandbox={LOCKED_IN}
      tabIndex={still ? -1 : undefined}
      className={`border-0 bg-surface ${className}`}
      onLoad={({ currentTarget }) => {
        // KEEP: the page has no origin of its own, so it can only be reached with '*'.
        currentTarget.contentWindow?.postMessage(
          { othrysScrollTo: place.current },
          '*',
        )
      }}
    />
  )
}
