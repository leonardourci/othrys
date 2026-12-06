import { useEffect, useRef, useState } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'

const MAX_ZOOM = 4
const TOGGLE_ZOOM = 2
const DOUBLE_TAP_MS = 300
const TAP_DISTANCE = 8
const WHEEL_ZOOM_RATE = 0.002
const WHEEL_LINE_PIXELS = 16

interface Point {
  x: number
  y: number
}

const distance = ({
  first,
  second,
}: {
  first: Point
  second: Point
}) => Math.hypot(
  first.x - second.x,
  first.y - second.y,
)
const midpoint = ({
  first,
  second,
}: {
  first: Point
  second: Point
}) => ({
  x: (first.x + second.x) / 2,
  y: (first.y + second.y) / 2,
})

export function ImageViewport({
  src,
  label,
}: {
  src: string
  label: string
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const toggle = useRef<() => void>(() => {})
  const [
    zoomed,
    setZoomed,
  ] = useState(false)

  useEffect(
    () => {
      const listeners = new AbortController()
      const options = {
        signal: listeners.signal,
        passive: false,
      }
      const surface = viewport.current!
      const picture = image.current!
      const pointers = new Map<number, Point>()
      let scale = 1
      let offset = {
        x: 0,
        y: 0,
      }
      let moved = false
      let started = {
        x: 0,
        y: 0,
      }
      let lastTap = 0

      const paint = () => {
        if (picture.naturalWidth === 0) {
          return
        }

        const fitted = Math.min(
          surface.clientWidth / picture.naturalWidth,
          surface.clientHeight / picture.naturalHeight,
        )
        const limitX = Math.max(
          0,
          (picture.naturalWidth * fitted * scale - surface.clientWidth) / 2,
        )
        const limitY = Math.max(
          0,
          (picture.naturalHeight * fitted * scale - surface.clientHeight) / 2,
        )
        offset = {
          x: Math.max(
            -limitX,
            Math.min(
              limitX,
              offset.x,
            ),
          ),
          y: Math.max(
            -limitY,
            Math.min(
              limitY,
              offset.y,
            ),
          ),
        }
        applyRuntimeStyle({
          element: picture,
          values: { transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` },
        })
        surface.dataset.zoomed = String(scale > 1)
        setZoomed(scale > 1)
      }

      const zoom = ({
        next,
        at,
      }: {
        next: number
        at: Point
      }) => {
        const bounded = Math.max(
          1,
          Math.min(
            MAX_ZOOM,
            next,
          ),
        )
        const ratio = bounded / scale
        offset = {
          x: at.x - (at.x - offset.x) * ratio,
          y: at.y - (at.y - offset.y) * ratio,
        }
        scale = bounded
        paint()
      }

      const point = ({
        clientX,
        clientY,
      }: {
        clientX: number
        clientY: number
      }) => {
        const box = surface.getBoundingClientRect()

        return {
          x: clientX - box.left - box.width / 2,
          y: clientY - box.top - box.height / 2,
        }
      }

      toggle.current = () => zoom({
        next: scale > 1 ? 1 : TOGGLE_ZOOM,
        at: {
          x: 0,
          y: 0,
        },
      })

      const down = (event: PointerEvent) => {
        if (event.button !== 0) {
          return
        }

        const at = point(event)
        pointers.set(
          event.pointerId,
          at,
        )
        surface.setPointerCapture(event.pointerId)
        started = at
        moved = pointers.size > 1
      }

      const move = (event: PointerEvent) => {
        const previous = pointers.get(event.pointerId)

        if (!previous) {
          return
        }

        const at = point(event)
        const before = [...pointers.values()]
        pointers.set(
          event.pointerId,
          at,
        )
        const after = [...pointers.values()]

        if (distance({
          first: started,
          second: at,
        }) > TAP_DISTANCE) {
          moved = true
        }

        if (before.length === 2 && after.length === 2) {
          const oldCenter = midpoint({
            first: before[0]!,
            second: before[1]!,
          })
          const center = midpoint({
            first: after[0]!,
            second: after[1]!,
          })
          const oldDistance = distance({
            first: before[0]!,
            second: before[1]!,
          })
          const newDistance = distance({
            first: after[0]!,
            second: after[1]!,
          })

          if (oldDistance > 0) {
            zoom({
              next: scale * newDistance / oldDistance,
              at: oldCenter,
            })
          }

          offset.x += center.x - oldCenter.x
          offset.y += center.y - oldCenter.y
        } else if (pointers.size === 1 && scale > 1) {
          offset.x += at.x - previous.x
          offset.y += at.y - previous.y
        }

        paint()
      }

      const up = (event: PointerEvent) => {
        if (!pointers.has(event.pointerId)) {
          return
        }

        const tap = !moved && pointers.size === 1 && event.type === 'pointerup'
        pointers.delete(event.pointerId)

        if (tap) {
          const now = performance.now()
          const desktop = event.pointerType === 'mouse'

          if (desktop || lastTap > 0 && now - lastTap < DOUBLE_TAP_MS) {
            zoom({
              next: scale > 1 ? 1 : TOGGLE_ZOOM,
              at: point(event),
            })
            lastTap = 0
          } else {
            lastTap = now
          }
        }

        moved = true
      }

      const wheel = (event: WheelEvent) => {
        event.preventDefault()
        const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? event.deltaY * WHEEL_LINE_PIXELS : event.deltaY
        zoom({
          next: scale * Math.exp(-delta * WHEEL_ZOOM_RATE),
          at: point(event),
        })
      }

      let gestureScale = 1

      const gesture = (event: Event) => {
        event.preventDefault()

        if (event.type === 'gesturestart') {
          gestureScale = scale
        } else if (event.type === 'gesturechange' && pointers.size < 2) {
          const input = event as Event & {
            scale: number
            clientX: number
            clientY: number
          }
          zoom({
            next: gestureScale * input.scale,
            at: point(input),
          })
        }
      }

      const reset = () => {
        scale = 1
        offset = {
          x: 0,
          y: 0,
        }

        if (picture.naturalWidth > 0) {
          paint()
        }
      }

      const gestures = [
        'gesturestart',
        'gesturechange',
        'gestureend',
      ]

      for (const name of gestures) {
        surface.addEventListener(
          name,
          gesture,
          options,
        )
      }

      const resize = new ResizeObserver(reset)
      resize.observe(surface)
      picture.addEventListener(
        'load',
        reset,
        options,
      )
      surface.addEventListener(
        'pointerdown',
        down,
        options,
      )
      surface.addEventListener(
        'pointermove',
        move,
        options,
      )
      surface.addEventListener(
        'pointerup',
        up,
        options,
      )
      surface.addEventListener(
        'pointercancel',
        up,
        options,
      )
      surface.addEventListener(
        'lostpointercapture',
        up,
        options,
      )
      surface.addEventListener(
        'wheel',
        wheel,
        options,
      )

      return () => {
        listeners.abort()
        resize.disconnect()
      }
    },
    [src],
  )

  return (
    <>
      <div className="flex shrink-0 justify-center px-4 py-1">
        <Button onClick={() => toggle.current()}>{zoomed ? 'Fit image' : 'Zoom in'}</Button>
      </div>
      <div
        ref={viewport}
        className="image-viewport relative min-h-0 flex-1 touch-none overflow-hidden select-none cursor-zoom-in data-[zoomed=true]:cursor-grab"
        role="group"
        aria-label="Image zoom and pan"
      >
        <img
          ref={image}
          src={src}
          alt={label}
          decoding="async"
          draggable={false}
          className="block size-full object-contain"
        />
      </div>
    </>
  )
}
