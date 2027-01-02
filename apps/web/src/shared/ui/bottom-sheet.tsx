import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { FloatingPanel } from './floating-panel.tsx'

export function BottomSheet({
  id,
  label,
  close,
  children,
}: {
  id: string
  opener: RefObject<HTMLElement | null>
  label: string
  close(): void
  children({ close }: { close(): void }): ReactNode
}) {
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(
    () => {
      const element = sheet.current
      element?.showPopover()
      element?.focus({ preventScroll: true })

      return () => element?.hidePopover()
    },
    [],
  )

  return (
    <FloatingPanel
      ref={sheet}
      id={id}
      popover="auto"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      className="sheet popover-open:flex inset-x-0 bottom-0 max-h-sheet-height w-full max-w-none flex-col overflow-hidden rounded-t-xl bg-surface p-0 pb-safe-bottom shadow-dialog outline-none backdrop:pointer-events-auto backdrop:bg-shadow"
      onToggle={({
        currentTarget,
        target,
        newState,
      }) => {
        if (target === currentTarget && newState === 'closed') {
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
    >{children({
        close: () => {
          sheet.current?.hidePopover()
          close()
        },
      })}
    </FloatingPanel>
  )
}
