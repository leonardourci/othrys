import { useLayoutEffect, type RefObject } from 'react'
import { applyRuntimeStyle } from './runtime-style.ts'

export function useAnchoredPanel({
  anchor,
  panel,
  open = true,
  below = false,
}: {
  anchor: RefObject<HTMLElement | null>
  panel: RefObject<HTMLDivElement | null>
  open?: boolean
  below?: boolean
}) {
  useLayoutEffect(
    () => {
      const element = panel.current

      if (!open || !element) {
        return
      }

      element.showPopover()

      const position = () => {
        const bounds = anchor.current?.getBoundingClientRect()

        if (bounds) {
          applyRuntimeStyle({
            element,
            values: {
              left: Math.max(
                8,
                Math.min(
                  bounds.left,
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
    ],
  )
}
