import { useRef, useState } from 'react'
import { clampViewSize } from '#preferences/view.ts'

const KEY_STEP = 8
const SHIFT_KEY_STEP = 32
const BESIDE = 'inset-y-0 cursor-col-resize after:w-px'
const EDGES = {
  right: {
    grows: 'ArrowRight',
    shrinks: 'ArrowLeft',
    direction: 1,
    place: `${BESIDE} -right-2.25 w-2.5 after:inset-y-0 after:left-px`,
  },
  'inner-right': {
    grows: 'ArrowRight',
    shrinks: 'ArrowLeft',
    direction: 1,
    place: `${BESIDE} -right-px w-2.25 after:inset-y-0 after:right-0`,
  },
  left: {
    grows: 'ArrowLeft',
    shrinks: 'ArrowRight',
    direction: -1,
    place: `${BESIDE} -left-1 w-2 after:inset-y-2.5 after:left-1`,
  },
  bottom: {
    grows: 'ArrowDown',
    shrinks: 'ArrowUp',
    direction: 1,
    place: 'inset-x-0 -bottom-3 h-3.5 cursor-row-resize after:inset-x-2.25 after:top-2.5 after:h-px',
  },
} as const

export type PanelEdge = keyof typeof EDGES

export interface PanelSize {
  now: number
  min: number
  max: number
  // Panels up to this edge that grow together, so the edge stays under the pointer.
  together?: number
}

export function Resize({
  label,
  edge = 'right',
  value,
  min,
  measure,
  onPreview,
  onCommit,
  onReset,
}: {
  label: string
  // The inner right edge keeps the drag area within the panel, for a panel that can end at the window's edge.
  edge?: PanelEdge
  // Left out while the panel has a default size that follows its surroundings.
  value?: number
  min: number
  // Read when a gesture starts: the panel may show smaller than its saved size, and its room changes with the window.
  measure({ panel }: { panel: HTMLElement }): PanelSize
  onPreview({ value }: { value: number | null }): void
  onCommit({ value }: { value: number }): unknown
  onReset(): unknown
}) {
  const [
    preview,
    setPreview,
  ] = useState<number | null>(null)
  const [
    pointerFocused,
    setPointerFocused,
  ] = useState(false)
  const [
    dragging,
    setDragging,
  ] = useState(false)
  const current = useRef<number | null>(null)
  const sizes = useRef<PanelSize | null>(null)
  const drag = useRef<{
    pointer: number
    start: number
  } | null>(null)

  const {
    grows,
    shrinks,
    direction,
    place,
  } = EDGES[edge]
  const horizontal = edge === 'bottom'
  const pointerAt = ({
    clientX,
    clientY,
  }: PointerEvent) => horizontal ? clientY : clientX

  const begin = ({ handle }: { handle: HTMLElement }) => {
    const started = measure({ panel: handle.parentElement! })
    sizes.current = started

    return started
  }

  const show = ({ size }: { size: number | null }) => {
    current.current = size
    setPreview(size)
    onPreview({ value: size })
  }

  const showWithin = ({
    size,
    limits,
  }: {
    size: number
    limits: PanelSize
  }) => show({
    size: clampViewSize({
      value: size,
      min: limits.min,
      max: limits.max,
    }),
  })

  const finish = ({ cancel = false }: { cancel?: boolean } = {}) => {
    const size = current.current
    sizes.current = null
    drag.current = null
    setDragging(false)
    show({ size: null })

    if (!cancel && size !== null && size !== value) {
      void onCommit({ value: size })
    }
  }

  const keys: string[] = [
    shrinks,
    grows,
    'Home',
    'End',
  ]
  const shown = preview ?? value
  const keyboardFocus = pointerFocused ? '' : 'focus-visible:after:bg-gold'

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuemin={min}
      aria-valuemax={Number.MAX_SAFE_INTEGER}
      aria-valuetext={shown === undefined ? 'Default size' : `${shown} pixels`}
      aria-valuenow={shown ?? min}
      data-resizing={dragging || preview !== null}
      className={`absolute z-6 touch-none outline-none after:absolute data-[resizing=true]:after:bg-gold max-phone:hidden ${place} ${keyboardFocus}`}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) {
          return
        }

        e.preventDefault()
        setPointerFocused(true)
        setDragging(true)
        e.currentTarget.focus()
        e.currentTarget.setPointerCapture(e.pointerId)
        begin({ handle: e.currentTarget })
        drag.current = {
          pointer: e.pointerId,
          start: pointerAt(e.nativeEvent),
        }
      }}
      onPointerMove={e => {
        const captured = drag.current?.pointer === e.pointerId
          && e.currentTarget.hasPointerCapture(e.pointerId)

        if (!drag.current || !sizes.current || !captured || e.buttons !== 1) {
          return
        }

        const moved = pointerAt(e.nativeEvent) - drag.current.start

        if (moved !== 0) {
          showWithin({
            size: sizes.current.now + direction * moved / (sizes.current.together ?? 1),
            limits: sizes.current,
          })
        } else if (current.current !== null) {
          show({ size: null })
        }
      }}
      onPointerUp={e => {
        const captured = drag.current?.pointer === e.pointerId
          && e.currentTarget.hasPointerCapture(e.pointerId)

        if (captured) {
          finish()
        }
      }}
      onPointerCancel={e => {
        if (drag.current?.pointer === e.pointerId) {
          finish({ cancel: true })
        }
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          finish({ cancel: true })
        }
      }}
      onDoubleClick={onReset}
      onBlur={() => {
        setPointerFocused(false)
        finish({ cancel: drag.current !== null })
      }}
      onKeyDown={e => {
        setPointerFocused(false)

        if (e.key === 'Escape' && sizes.current) {
          e.preventDefault()
          e.stopPropagation()
          finish({ cancel: true })

          return
        }

        if (drag.current || !keys.includes(e.key)) {
          return
        }

        e.preventDefault()
        e.stopPropagation()
        const limits = sizes.current ?? begin({ handle: e.currentTarget })
        const from = current.current ?? limits.now
        const step = e.shiftKey ? SHIFT_KEY_STEP : KEY_STEP
        const targets: Record<string, number> = {
          [shrinks]: from - step,
          [grows]: from + step,
          Home: limits.min,
          End: limits.max,
        }
        showWithin({
          size: targets[e.key]!,
          limits,
        })
      }}
      onKeyUp={e => {
        if (!drag.current && keys.includes(e.key)) {
          finish()
        }
      }}
    />
  )
}
