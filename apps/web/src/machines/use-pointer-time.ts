import { useEffect, useEffectEvent, useRef, type PointerEvent } from 'react'
import type { Span } from './ranges.ts'

const CLICK_SLOP = 4
const PLOT = '[data-plot]'

const isOnButton = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element && target.closest('button') !== null

const plotOf = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element ? target.closest(PLOT) : null

function timeIn({
  plot,
  clientX,
  span,
}: {
  plot: DOMRect
  clientX: number
  span: Span
}): number {
  const share = Math.min(
    1,
    Math.max(
      0,
      (clientX - plot.left) / plot.width,
    ),
  )

  return Math.min(
    span.from + share * (span.to - span.from),
    span.to - 1,
  )
}

export function clickedTime({
  target,
  clientX,
  span,
}: {
  target: EventTarget | null
  clientX: number
  span: Span
}): number | undefined {
  const plot = plotOf({ target })

  return plot ? timeIn({
    plot: plot.getBoundingClientRect(),
    clientX,
    span,
  }) : undefined
}

export function usePointerTime({
  span,
  show,
  pick,
  drag,
}: {
  span: Span
  show({ at }: { at: number }): void
  pick({ at }: { at: number }): void
  drag?({ ms }: { ms: number }): void
}) {
  const plots = useRef<HTMLDivElement>(null)
  const box = useRef<DOMRect>(null)
  const frame = useRef(0)
  const pointedAt = useRef<number>(null)
  const draggedBy = useRef(0)
  const pressed = useRef<{
    x: number
    at: number
    moved: boolean
  }>(null)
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
      show({
        at: timeIn({
          plot,
          clientX: pointedAt.current,
          span,
        }),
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
    if (pressed.current && Math.abs(pressed.current.x - clientX) > CLICK_SLOP) {
      pressed.current.moved = true
    }

    if (heldAt.current !== null) {
      if (!pressed.current?.moved) {
        return
      }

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
        button,
      }: PointerEvent) => {
        pressed.current = null

        if (button === 0 && !isOnButton({ target }) && measure({ target })) {
          pressed.current = {
            x: clientX,
            at: timeIn({
              plot: box.current!,
              clientX,
              span,
            }),
            moved: false,
          }
          plots.current?.focus({ preventScroll: true })
        }

        if (drag && !isOnButton({ target }) && measure({ target })) {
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
      onPointerUp: () => {
        release()
        const click = pressed.current
        pressed.current = null

        if (click && !click.moved) {
          cancelAnimationFrame(frame.current)
          frame.current = 0
          pointedAt.current = null
          pick({ at: click.at })
        }
      },
      onPointerCancel: () => {
        release()
        pressed.current = null
      },
    },
  }
}
