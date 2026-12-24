import { createContext, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useCovered } from '#web-shared/covered.tsx'

const TWO_PLACES_FROM = 1800
const THREE_PLACES_FROM = 2400
const FLOATING_CARD = '[data-floating-card]'
const MESSAGE_BOX = '.composer-text'
const OWN_ESCAPE = 'dialog, [popover], [role=menu], [role=listbox]'
// The history entry a full-screen card owns, so Back closes it; the Android app's Back checks for it too.
const CARD_ENTRY = 'floatingCard'

const Layer = createContext<HTMLElement | null>(null)

export function floatingPlaces({
  width,
  phone,
}: {
  width: number
  phone: boolean
}) {
  if (phone || width < TWO_PLACES_FROM) {
    return 1
  }

  return width < THREE_PLACES_FROM ? 2 : 3
}

const floatingCardOf = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element ? target.closest<HTMLElement>(FLOATING_CARD) : null

export function FloatingCards({
  shown,
  active,
  closeLast,
  used,
  typed,
  children,
}: {
  shown: boolean
  active: boolean
  closeLast(): void
  used({ id }: { id: string }): void
  typed({ id }: { id: string }): void
  children: ReactNode
}) {
  const [
    layer,
    setLayer,
  ] = useState<HTMLDivElement | null>(null)
  const covered = useCovered()
  useEffect(
    () => {
      if (!layer) {
        return
      }

      const focused = (event: FocusEvent) => {
        const id = floatingCardOf({ target: event.target })?.dataset.floatingCard

        if (!id) {
          return
        }

        used({ id })
      }

      const input = (event: Event) => {
        const id = floatingCardOf({ target: event.target })?.dataset.floatingCard

        if (id && event.target instanceof Element && event.target.closest(MESSAGE_BOX)) {
          typed({ id })
        }
      }

      const pointed = (event: PointerEvent) => {
        const id = floatingCardOf({ target: event.target })?.dataset.floatingCard

        if (id) {
          used({ id })
        }
      }

      layer.addEventListener(
        'focusin',
        focused,
      )
      layer.addEventListener(
        'input',
        input,
      )
      layer.addEventListener(
        'pointerdown',
        pointed,
      )

      return () => {
        layer.removeEventListener(
          'focusin',
          focused,
        )
        layer.removeEventListener(
          'input',
          input,
        )
        layer.removeEventListener(
          'pointerdown',
          pointed,
        )
      }
    },
    [
      layer,
      used,
      typed,
    ],
  )
  useEffect(
    () => {
      if (!active || covered || !layer) {
        return
      }

      const controller = new AbortController()
      window.addEventListener(
        'keydown',
        (event: KeyboardEvent) => {
          const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
          const owned = event.target instanceof Element && !!event.target.closest(OWN_ESCAPE)
          const ignored = event.defaultPrevented || event.isComposing || modified || owned

          if (event.key !== 'Escape' || ignored || !layer.querySelector(FLOATING_CARD)) {
            return
          }

          event.preventDefault()
          closeLast()
        },
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [
      active,
      covered,
      layer,
      closeLast,
    ],
  )

  return (
    <>
      <div
        ref={setLayer}
        hidden={covered}
        className="floating-cards pointer-events-none absolute inset-0 z-5 flex justify-end gap-3 overflow-hidden p-2 max-phone:fixed max-phone:z-75 max-phone:p-0 [&[hidden]]:hidden"
      />
      <Layer value={shown ? layer : null}>{children}</Layer>
    </>
  )
}

export function FloatingCard({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: ReactNode
}) {
  const layer = useContext(Layer)

  if (!layer) {
    return null
  }

  return createPortal(
    <div
      role="dialog"
      aria-label={title}
      data-floating-card={id}
      className="pointer-events-auto flex h-full w-floating-card min-w-0 flex-none rounded-card bg-surface shadow-dialog max-phone:w-full max-phone:rounded-none"
    >
      {children}
    </div>,
    layer,
  )
}

// On a phone the open card fills the screen, so Back closes it: while it is open it owns the top history entry.
// Closing it any other way gives the entry back, so Back afterwards does what it did before the card opened.
export function useBackClosesCard({
  id,
  close,
}: {
  // The full-screen card, or null when none is open or the window is wider than a phone.
  id: string | null
  close({ id }: { id: string }): void
}) {
  const closeOnBack = useEffectEvent(close)
  const owned = useRef<string | null>(null)

  useEffect(
    () => {
      const entry = history.state?.[CARD_ENTRY]

      if (id === null) {
        if (owned.current && entry === owned.current) {
          history.back()
        }

        owned.current = null

        return
      }

      owned.current = id

      if (entry === id) {
        return
      }

      const state = {
        ...history.state,
        [CARD_ENTRY]: id,
      }

      if (entry) {
        history.replaceState(
          state,
          '',
        )
      } else {
        history.pushState(
          state,
          '',
        )
      }
    },
    [id],
  )
  useEffect(
    () => {
      if (id === null) {
        return
      }

      const controller = new AbortController()
      window.addEventListener(
        'popstate',
        () => {
          if (history.state?.[CARD_ENTRY] !== id) {
            owned.current = null
            closeOnBack({ id })
          }
        },
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [id],
  )
}
