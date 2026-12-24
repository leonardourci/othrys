import { useEffect, useEffectEvent, useRef, type PointerEvent } from 'react'
import type { Span } from './ranges.ts'

const PLOT = '[data-plot]'

// A row that opens something is clicked, never dragged.
const isClicked = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element && target.closest('button') !== null

const plotOf = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element ? target.closest(PLOT) : null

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

  const wheeled = useEffectEvent(({ event }: { event: WheelEvent }) => {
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
      const listener = (event: WheelEvent) => wheeled({ event })
      observer.observe(element)
      element.addEventListener(
        'wheel',
        listener,
        { passive: false },
      )

      return () => {
        observer.disconnect()
        element.removeEventListener(
          'wheel',
          listener,
        )
        cancelAnimationFrame(frame.current)
      }
    },
    [],
  )

  const point = ({
    target,
    clientX,
  }: Pick<PointerEvent, 'target' | 'clientX'>) => {
    if (heldAt.current !== null) {
      draggedBy.current += heldAt.current - clientX
      heldAt.current = clientX
      soon()
    } else if (measure({ target })) {
      pointedAt.current = clientX
      soon()
    }
  }

  const release = () => {
    heldAt.current = null
  }

  return {
    plots,
    handlers: {
      onPointerDown: ({
        target,
        clientX,
        currentTarget,
        pointerId,
      }: PointerEvent) => {
        if (drag && !isClicked({ target }) && measure({ target })) {
          heldAt.current = clientX
          currentTarget.setPointerCapture(pointerId)
        } else {
          point({
            target,
            clientX,
          })
        }
      },
      onPointerMove: ({
        target,
        clientX,
      }: PointerEvent) => point({
        target,
        clientX,
      }),
      onPointerUp: release,
      onPointerCancel: release,
    },
  }
}
