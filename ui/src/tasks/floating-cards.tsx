import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useCovered } from '#web-shared/covered.tsx'

// Open cards float in fixed places from the right of the rows: one on a laptop or phone, two from 1800 px, three from 2400 px.
const TWO_PLACES_FROM = 1800
const THREE_PLACES_FROM = 2400
const FLOATING_CARD = '[data-floating-card]'
const MESSAGE_BOX = '.composer-text'
// Escape inside these belongs to them, not to the card behind.
const OWN_ESCAPE = 'dialog, [popover], [role=menu], [role=listbox]'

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

// The layer the open cards float in, over the rows and never over the chat; Escape closes the last used card.
export function FloatingCards({
  shown,
  active,
  closeLast,
  used,
  typed,
  children,
}: {
  // Only the shown Titan's cards cover a phone's screen.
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
  // Settings or Memory covering the page keeps the cards and their text, out of sight and out of Escape's reach.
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

        if ((event.target as Element).closest(MESSAGE_BOX)) {
          typed({ id })
        }
      }

      const input = (event: Event) => {
        const id = floatingCardOf({ target: event.target })?.dataset.floatingCard

        if (id) {
          typed({ id })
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

      return () => {
        layer.removeEventListener(
          'focusin',
          focused,
        )
        layer.removeEventListener(
          'input',
          input,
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

      // eslint-disable-next-line othrys/object-params -- addEventListener owns the handler signature.
      const escape = (event: KeyboardEvent) => {
        const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
        const owned = event.target instanceof Element && !!event.target.closest(OWN_ESCAPE)
        const ignored = event.defaultPrevented || event.isComposing || modified || owned

        if (event.key !== 'Escape' || ignored || !layer.querySelector(FLOATING_CARD)) {
          return
        }

        event.preventDefault()
        closeLast()
      }

      addEventListener(
        'keydown',
        escape,
      )

      return () => removeEventListener(
        'keydown',
        escape,
      )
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

// One open card in its place; a phone shows it full screen. A non-modal window: the page behind stays usable.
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
