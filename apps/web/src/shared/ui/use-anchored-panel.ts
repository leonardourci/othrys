import { useLayoutEffect, type RefObject } from 'react'
import { applyRuntimeStyle } from './runtime-style.ts'

export function useAnchoredPanel({
  anchor,
  panel,
  open = true,
  below = false,
  align = 'start',
  fit = false,
}: {
  anchor?: RefObject<HTMLElement | null>
  panel: RefObject<HTMLDivElement | null>
  open?: boolean
  below?: boolean
  align?: 'start' | 'end'
  fit?: boolean
}) {
  useLayoutEffect(
    () => {
      const element = panel.current

      if (!open || !element || !anchor) {
        return
      }

      element.showPopover()

      const position = () => {
        const bounds = anchor.current?.getBoundingClientRect()

        if (bounds) {
          if (fit) {
            applyRuntimeStyle({
              element,
              values: { width: bounds.width },
            })
          }

          const left = align === 'end' ? bounds.right - element.offsetWidth : bounds.left
          applyRuntimeStyle({
            element,
            values: {
              left: Math.max(
                8,
                Math.min(
                  left,
                  innerWidth - element.offsetWidth - 8,
                ),
              ),
            },
          })
          const above = bounds.top - element.offsetHeight - 6
          const under = bounds.bottom + 6
          const fitsBelow = innerHeight - under >= element.offsetHeight
          const top = fitsBelow && (below || above < 8) ? under : above
          applyRuntimeStyle({
            element,
            values: {
              top: Math.max(
                8,
                Math.min(
                  top,
                  innerHeight - element.offsetHeight - 8,
                ),
              ),
            },
          })
        }
      }

      position()
      const observer = new ResizeObserver(position)
      observer.observe(element)

      if (fit && anchor.current) {
        observer.observe(anchor.current)
      }

      window.addEventListener(
        'resize',
        position,
      )
      document.addEventListener(
        'scroll',
        position,
        true,
      )

      return () => {
        observer.disconnect()
        window.removeEventListener(
          'resize',
          position,
        )
        document.removeEventListener(
          'scroll',
          position,
          true,
        )
      }
    },
    [
      anchor,
      panel,
      open,
      below,
      align,
      fit,
    ],
  )
}
