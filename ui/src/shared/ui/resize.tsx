import { useRef, useState } from 'react'
import { clampViewSize } from '#preferences/view.ts'

const KEY_STEP = 8
const SHIFT_KEY_STEP = 32
const KEYS = [
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]

export interface PanelWidths {
  now: number
  min: number
  max: number
}

export function Resize({
  label,
  inside = false,
  value,
  min,
  measure,
  onPreview,
  onCommit,
  onReset,
}: {
  label: string
  // Keeps the grip within the panel, for a panel that can end at the window's edge.
  inside?: boolean
  value: number
  min: number
  // Read when a gesture starts: the panel may show narrower than its saved width, and its room changes with the window.
  measure({ panel }: { panel: HTMLElement }): PanelWidths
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
  const current = useRef<number | null>(null)
  const widths = useRef<PanelWidths | null>(null)
  const drag = useRef<{
    pointer: number
    start: number
  } | null>(null)

  const begin = ({ handle }: { handle: HTMLElement }) => {
    const started = measure({ panel: handle.parentElement! })
    widths.current = started

    return started
  }

  const show = ({ width }: { width: number | null }) => {
    current.current = width
    setPreview(width)
    onPreview({ value: width })
  }

  const showWithin = ({
    width,
    limits,
  }: {
    width: number
    limits: PanelWidths
  }) => show({
    width: clampViewSize({
      value: width,
      min: limits.min,
      max: limits.max,
    }),
  })

  const finish = ({ cancel = false }: { cancel?: boolean } = {}) => {
    const width = current.current
    widths.current = null
    drag.current = null
    show({ width: null })

    if (!cancel && width !== null && width !== value) {
      void onCommit({ value: width })
    }
  }

  const place = inside ? 'right-0 w-2 after:right-0' : '-right-2.25 w-3 after:left-0.5'
  const keyboardFocus = pointerFocused ? '' : 'focus-visible:after:bg-gold focus-visible:after:opacity-100'

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={Number.MAX_SAFE_INTEGER}
      aria-valuetext={`${preview ?? value} pixels`}
      aria-valuenow={preview ?? value}
      data-resizing={preview !== null}
      className={`absolute inset-y-0 z-6 cursor-col-resize touch-none outline-none after:absolute after:top-resize-grip after:block after:h-11 after:w-1 after:rounded-sm after:bg-muted after:opacity-70 after:transition-colors hover:after:bg-gold hover:after:opacity-100 data-[resizing=true]:after:bg-gold data-[resizing=true]:after:opacity-100 max-phone:hidden ${place} ${keyboardFocus}`}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) {
          return
        }

        e.preventDefault()
        setPointerFocused(true)
        e.currentTarget.focus()
        e.currentTarget.setPointerCapture(e.pointerId)
        begin({ handle: e.currentTarget })
        drag.current = {
          pointer: e.pointerId,
          start: e.clientX,
        }
      }}
      onPointerMove={e => {
        const captured = drag.current?.pointer === e.pointerId
          && e.currentTarget.hasPointerCapture(e.pointerId)

        if (!drag.current || !widths.current || !captured || e.buttons !== 1) {
          return
        }

        const delta = e.clientX - drag.current.start

        if (delta !== 0) {
          showWithin({
            width: widths.current.now + delta,
            limits: widths.current,
          })
        } else if (current.current !== null) {
          show({ width: null })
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

        if (e.key === 'Escape' && widths.current) {
          e.preventDefault()
          e.stopPropagation()
          finish({ cancel: true })

          return
        }

        if (drag.current || !KEYS.includes(e.key)) {
          return
        }

        e.preventDefault()
        e.stopPropagation()
        const limits = widths.current ?? begin({ handle: e.currentTarget })
        const from = current.current ?? limits.now
        const step = e.shiftKey ? SHIFT_KEY_STEP : KEY_STEP
        const targets: Record<string, number> = {
          ArrowLeft: from - step,
          ArrowRight: from + step,
          Home: limits.min,
          End: limits.max,
        }
        showWithin({
          width: targets[e.key]!,
          limits,
        })
      }}
      onKeyUp={e => {
        if (!drag.current && KEYS.includes(e.key)) {
          finish()
        }
      }}
    />
  )
}
