import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { FloatingPanel } from './floating-panel.tsx'
import { useOutsideDismissal } from './outside-dismissal.ts'

export function BottomSheet({
  id,
  label,
  opener,
  close,
  children,
}: {
  id: string
  label: string
  opener: RefObject<HTMLElement | null>
  close(): void
  children({ close }: { close(): void }): ReactNode
}) {
  const sheet = useRef<HTMLDivElement>(null)

  const closeToOpener = () => {
    sheet.current?.hidePopover()
    close()
    opener.current?.focus({ preventScroll: true })
  }

  useOutsideDismissal({
    surface: sheet,
    containsOpener: ({ target }) => target instanceof Element
      && !!target.closest(`[aria-controls~="${CSS.escape(id)}"]`),
    close,
    escape: closeToOpener,
    consumePointer: true,
  })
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
      popover="manual"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      className="sheet popover-open:flex inset-x-0 bottom-0 max-h-sheet-height w-full max-w-none flex-col overflow-hidden rounded-t-xl bg-surface p-0 pb-safe-bottom shadow-dialog outline-none backdrop:pointer-events-none backdrop:bg-shadow"
    >{children({ close: closeToOpener })}
    </FloatingPanel>
  )
}
