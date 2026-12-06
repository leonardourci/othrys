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
  const toggle = useRef<() => void>(null)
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
      const surface = viewport.current
      const picture = image.current

      if (!surface || !picture) {
        return
      }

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
      let lastTap: {
        time: number
        at: Point
      } | undefined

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
        destination = at,
      }: {
        next: number
        at: Point
        destination?: Point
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
          x: destination.x - (at.x - offset.x) * ratio,
          y: destination.y - (at.y - offset.y) * ratio,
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

      const toggleZoom = ({ at }: { at: Point }) => zoom({
        next: scale > 1 ? 1 : TOGGLE_ZOOM,
        at,
      })
      toggle.current = () => toggleZoom({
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
        const other = pointers.size === 2
          ? [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1]
          : undefined
        pointers.set(
          event.pointerId,
          at,
        )

        if (distance({
          first: started,
          second: at,
        }) > TAP_DISTANCE) {
          moved = true
        }

        if (other) {
          const oldCenter = midpoint({
            first: previous,
            second: other,
          })
          const center = midpoint({
            first: at,
            second: other,
          })
          const oldDistance = distance({
            first: previous,
            second: other,
          })
          const newDistance = distance({
            first: at,
            second: other,
          })
          zoom({
            next: oldDistance > 0 ? scale * newDistance / oldDistance : scale,
            at: oldCenter,
            destination: center,
          })
        } else if (pointers.size === 1 && scale > 1 && moved) {
          offset.x += at.x - previous.x
          offset.y += at.y - previous.y
          paint()
        }
      }

      const up = (event: PointerEvent) => {
        if (!pointers.has(event.pointerId)) {
          return
        }

        const tap = !moved && pointers.size === 1 && event.type === 'pointerup'
        pointers.delete(event.pointerId)

        if (!tap) {
          lastTap = undefined

          return
        }

        const time = performance.now()
        const at = point(event)
        const nearbyTap = lastTap && distance({
          first: lastTap.at,
          second: at,
        }) <= TAP_DISTANCE
        const doubleTap = lastTap && nearbyTap && time - lastTap.time < DOUBLE_TAP_MS

        if (event.pointerType === 'mouse' || doubleTap) {
          toggleZoom({ at })
          lastTap = undefined
        } else {
          lastTap = {
            time,
            at,
          }
        }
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
        lastTap = undefined
        offset = {
          x: 0,
          y: 0,
        }

        paint()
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
        toggle.current = null
        listeners.abort()
        resize.disconnect()
      }
    },
    [src],
  )

  return (
    <>
      <div className="flex shrink-0 justify-center px-4 py-1">
        <Button onClick={() => toggle.current?.()}>{zoomed ? 'Fit image' : 'Zoom in'}</Button>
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
