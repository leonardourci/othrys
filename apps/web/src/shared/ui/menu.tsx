import { applyRuntimeStyle } from './runtime-style.ts'
import { FloatingPanel } from './floating-panel.tsx'
import { useAnchoredPanel } from './use-anchored-panel.ts'
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

interface Point {
  x: number
  y: number
}

type MenuPlace = {
  at: Point
  anchor?: undefined
} | {
  anchor: RefObject<HTMLElement | null>
  at?: undefined
}

const placeAt = ({
  element,
  at,
}: {
  element: HTMLDivElement
  at: Point
}) => {
  element.showPopover()
  applyRuntimeStyle({
    element,
    values: {
      left: Math.max(
        8,
        Math.min(
          at.x,
          innerWidth - element.offsetWidth - 8,
        ),
      ),
    },
  })
  applyRuntimeStyle({
    element,
    values: {
      top: Math.max(
        8,
        Math.min(
          at.y,
          innerHeight - element.offsetHeight - 8,
        ),
      ),
    },
  })
}

const menuItems = ({ panel }: { panel: HTMLElement }) =>
  [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]

function focusStep({
  panel,
  key,
}: {
  panel: HTMLElement
  key: string
}) {
  const items = menuItems({ panel })

  if (items.length === 0) {
    return false
  }

  const at = items.indexOf(document.activeElement as HTMLElement)
  const targets: Record<string, number> = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at <= 0 ? items.length : at) - 1,
    Home: 0,
    End: items.length - 1,
  }

  if (!Object.hasOwn(
    targets,
    key,
  )) {
    return false
  }

  items[targets[key]]?.focus()

  return true
}

export function ContextMenu({
  label,
  at,
  anchor,
  trigger,
  contextTrigger,
  close,
  children,
}: MenuPlace & {
  label: string
  // A button that opens the menu on press: every pointer press on it is left to its own click.
  trigger?: RefObject<HTMLElement | null>
  // An area that opens the menu only by right click: just that press is left to reopen the menu; other presses dismiss it.
  contextTrigger?: RefObject<HTMLElement | null>
  close(): void
  children: ReactNode
}) {
  const menu = useRef<HTMLDivElement>(null)
  useAnchoredPanel({
    anchor,
    panel: menu,
    align: 'end',
  })
  useLayoutEffect(
    () => {
      const element = menu.current

      if (!element) {
        return
      }

      if (at) {
        placeAt({
          element,
          at,
        })
      }

      element.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    },
    [at],
  )
  useEffect(
    () => {
      const outside = (event: PointerEvent) => {
        const target = event.target as Node
        const reopening = event.button === 2 && contextTrigger?.current?.contains(target)
        const inside = menu.current?.contains(target)
          || anchor?.current?.contains(target)
          || trigger?.current?.contains(target)
          || reopening

        if (!inside) {
          close()
        }
      }

      document.addEventListener(
        'pointerdown',
        outside,
      )

      return () => document.removeEventListener(
        'pointerdown',
        outside,
      )
    },
    [
      close,
      anchor,
      trigger,
      contextTrigger,
    ],
  )

  return (
    <FloatingPanel
      className="context-menu menu-items z-30 max-h-menu-height max-w-menu-viewport min-w-menu rounded-lg p-1 [&>.button]:flex [&>.button]:min-h-8.5 [&>.button]:w-full [&>.button]:justify-start [&>.button]:rounded-sm [&>.button]:border-0 [&>.button]:px-2.5 [&>.button]:py-1.75 [&>.button]:text-left [&>.button]:text-ui [&>.button]:text-ink [&>.button]:normal-case"
      role="menu"
      aria-label={label}
      ref={menu}
      popover="manual"
      // eslint-disable-next-line othrys/object-params -- React owns the div event signature.
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); close()
        } else if (focusStep({
          panel: event.currentTarget,
          key: event.key,
        })) {
          event.preventDefault()
        }
      }}
      // eslint-disable-next-line othrys/object-params -- React owns the div event signature.
      onClick={e => {
        const button = (e.target as Element).closest('button')

        if (button) {
          close()
        }
      }}
    >{children}
    </FloatingPanel>
  )
}

export const menuPoint = ({
  event,
}: {
  event: {
    clientX?: number
    clientY?: number
    currentTarget: Element
  }
}) => {
  const box = event.currentTarget.getBoundingClientRect()

  return event.clientX ? {
    x: event.clientX,
    y: event.clientY ?? box.bottom,
  } : {
    x: box.left + 12,
    y: box.bottom,
  }
}

export const opensMenu = ({ event }: {
  event: {
    key: string
    shiftKey: boolean
  }
}) =>
  event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
