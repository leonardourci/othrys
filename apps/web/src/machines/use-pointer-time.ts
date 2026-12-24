import { useEffect, useEffectEvent, useRef, type PointerEvent } from 'react'
import type { Span } from './ranges.ts'

const PLOT = '[data-plot]'

const plotOf = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element ? target.closest(PLOT) : null

// One update a frame, and the plot is measured once instead of at every move.
export function usePointerTime({
  span,
  show,
  drag,
}: {
  span: Span
  show({ at }: { at: number }): void
  drag?({ ms }: { ms: number }): void
}) {
  const plots = useRef<HTMLDivElement>(null)
  const box = useRef<DOMRect>(null)
  const frame = useRef(0)
  const pointedAt = useRef<number>(null)
  const draggedBy = useRef(0)
  const heldAt = useRef<number>(null)

  const update = useEffectEvent(() => {
    frame.current = 0
    const plot = box.current
    const length = span.to - span.from

    if (!plot) {
      return
    }

    if (draggedBy.current) {
      drag?.({ ms: draggedBy.current / plot.width * length })
      draggedBy.current = 0
    } else if (pointedAt.current !== null) {
      const share = (pointedAt.current - plot.left) / plot.width
      const inside = Math.min(
        1,
        Math.max(
          0,
          share,
        ),
      )
      show({
        at: Math.min(
          span.from + inside * length,
          span.to - 1,
        ),
      })
    }

    pointedAt.current = null
  })

  const soon = () => {
    frame.current ||= requestAnimationFrame(update)
  }

  const measure = ({ target }: { target: EventTarget | null }) => {
    const plot = plotOf({ target })

    if (plot) {
      box.current ??= plot.getBoundingClientRect()
    }

    return plot !== null
  }

  // eslint-disable-next-line othrys/object-params -- The browser owns the event signature.
  const wheeled = useEffectEvent((event: WheelEvent) => {
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY)

    if (!drag || !sideways || !measure({ target: event.target })) {
      return
    }

    event.preventDefault()
    draggedBy.current += event.deltaX
    soon()
  })

  useEffect(
    () => {
      const element = plots.current!
      const observer = new ResizeObserver(() => {
        box.current = null
      })
      observer.observe(element)
      element.addEventListener(
        'wheel',
        wheeled,
        { passive: false },
      )

      return () => {
        observer.disconnect()
        element.removeEventListener(
          'wheel',
          wheeled,
        )
        cancelAnimationFrame(frame.current)
      }
    },
    [],
  )

  const point = ({ event }: { event: PointerEvent }) => {
    if (heldAt.current !== null) {
      draggedBy.current += heldAt.current - event.clientX
      heldAt.current = event.clientX
      soon()
    } else if (measure({ target: event.target })) {
      pointedAt.current = event.clientX
      soon()
    }
  }

  const release = () => {
    heldAt.current = null
  }

  return {
    plots,
    handlers: {
      // eslint-disable-next-line othrys/object-params -- React owns the event signature.
      onPointerDown: (event: PointerEvent) => {
        if (drag && measure({ target: event.target })) {
          heldAt.current = event.clientX
          event.currentTarget.setPointerCapture(event.pointerId)
        } else {
          point({ event })
        }
      },
      // eslint-disable-next-line othrys/object-params -- React owns the event signature.
      onPointerMove: (event: PointerEvent) => point({ event }),
      onPointerUp: release,
      onPointerCancel: release,
    },
  }
}
