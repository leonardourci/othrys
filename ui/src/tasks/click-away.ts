import { useEffect, useRef, type RefObject } from 'react'

// Menus, pickers and dialogs open outside the form's element but still belong to it.
const FLOATING = '[popover], dialog, [role=dialog], [role=menu], [role=listbox]'

export function useClickAway({
  area,
  away,
}: {
  area: RefObject<HTMLElement | null>
  away(): void
}) {
  const latest = useRef(away)
  latest.current = away

  useEffect(
    () => {
      const pressed = (event: PointerEvent) => {
        const target = event.target

        if (!(target instanceof Element)) {
          return
        }

        const belongs = area.current?.contains(target) || target.closest(FLOATING)

        if (belongs) {
          return
        }

        latest.current()
      }

      document.addEventListener(
        'pointerdown',
        pressed,
      )

      return () => document.removeEventListener(
        'pointerdown',
        pressed,
      )
    },
    [area],
  )
}
