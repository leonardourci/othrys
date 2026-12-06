import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { FloatingPanel } from './floating-panel.tsx'

export function BottomSheet({
  label,
  close,
  children,
}: {
  label: string
  close(): void
  children: ReactNode
}) {
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(
    () => {
      const element = sheet.current
      element?.showPopover()
      element?.focus({ preventScroll: true })

      return () => {
        const focused = document.activeElement

        // Choosing a destination must not restore the previous phone editor and keyboard.
        if (focused instanceof HTMLElement && element?.contains(focused)) {
          focused.blur()
        }

        element?.hidePopover()
      }
    },
    [],
  )

  return (
    <FloatingPanel
      ref={sheet}
      popover="auto"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      className="sheet popover-open:flex inset-x-0 bottom-0 max-h-sheet-height w-full max-w-none flex-col overflow-hidden rounded-t-xl bg-surface p-0 pb-safe-bottom shadow-dialog outline-none backdrop:pointer-events-auto backdrop:bg-shadow"
      onToggle={({ newState }) => {
        if (newState === 'closed') {
          close()
        }
      }}
      onBlur={({
        currentTarget,
        relatedTarget,
      }) => {
        if (relatedTarget instanceof Node && !currentTarget.contains(relatedTarget)) {
          close()
        }
      }}
    >{children}
    </FloatingPanel>
  )
}
