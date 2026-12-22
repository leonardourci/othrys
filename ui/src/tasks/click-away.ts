import { useEffect, useRef, type RefObject } from 'react'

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

        const floating = target.closest(FLOATING)
        // A dialog that holds the form, like the task modal, is the page around it rather than one of its menus.
        const ownMenu = floating && !floating.contains(area.current)
        const belongs = area.current?.contains(target) || ownMenu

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
