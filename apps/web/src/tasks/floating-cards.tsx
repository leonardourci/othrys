import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ComponentProps, type Dispatch, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FLOATING_CARDS, floatingCardsFitting, widestFloatingCard } from '#web-shared/card-sizing.ts'
import { useCovered } from '#web-shared/covered.tsx'
import { useBackdropPress } from '#web-shared/ui/backdrop-press.ts'
import { useModalCard } from '#web-shared/ui/modal-card.ts'
import { NewerVersionNotice } from '#web-shared/ui/newer-version-notice.tsx'
import { Resize, type PanelSize } from '#web-shared/ui/resize.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useCardSize } from './presentation.ts'

const TWO_PLACES_FROM = 1800
const THREE_PLACES_FROM = 2400
const FLOATING_CARD = '[data-floating-card]'
const MESSAGE_BOX = '.composer-text'
const OWN_ESCAPE = 'dialog:modal, [popover], [role=menu], [role=listbox]'
const CARD_ENTRY = 'floatingCard'

function plainEscape({ event }: { event: KeyboardEvent }): boolean {
  const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
  const owned = event.target instanceof Element && !!event.target.closest(OWN_ESCAPE)

  return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !modified && !owned
}

const Layer = createContext<HTMLElement | null>(null)
const CardInUse = createContext<string | null>(null)
export const useCardInUse = ({ id }: { id: string }) => useContext(CardInUse) === id
const ShowDraggedWidth = createContext<Dispatch<number | null>>(() => {})

const placesInWindow = ({ width }: { width: number }) => {
  if (width < TWO_PLACES_FROM) {
    return 1
  }

  return width < THREE_PLACES_FROM ? 2 : 3
}

export function useFloatingPlaces({
  rows,
  width,
  phone,
}: {
  rows: HTMLElement | null
  width: number
  phone: boolean
}) {
  const most = phone ? 1 : placesInWindow({ width })
  const { saved: card } = useCardSize({ field: 'cardWidth' })
  const [
    fitting,
    setFitting,
  ] = useState(most)
  useLayoutEffect(
    () => {
      if (!rows) {
        return
      }

      const measure = () => setFitting(floatingCardsFitting({
        width: rows.offsetWidth,
        card,
      }))
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(rows)

      return () => observer.disconnect()
    },
    [
      rows,
      card,
    ],
  )

  return Math.min(
    most,
    fitting,
  )
}

const floatingCardOf = ({ target }: { target: EventTarget | null }) =>
  target instanceof Element ? target.closest<HTMLElement>(FLOATING_CARD) : null

export function FloatingCards({
  shown,
  active,
  lastUsed,
  closeLast,
  used,
  typed,
  children,
}: {
  shown: boolean
  active: boolean
  lastUsed: string | null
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
  const { saved } = useCardSize({ field: 'cardWidth' })
  const [
    dragged,
    setDragged,
  ] = useState<number | null>(null)
  const width = dragged ?? saved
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
          const closes = plainEscape({ event }) && !useModalCard.getState()

          if (!closes || !layer.querySelector(FLOATING_CARD)) {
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
        style={runtimeStyle({ floatingCard: width === undefined ? undefined : `${width}px` })}
        className="floating-cards pointer-events-none absolute inset-0 z-7 flex justify-end gap-3 overflow-hidden p-2 max-phone:fixed max-phone:z-75 max-phone:p-0 [&[hidden]]:hidden"
      />
      <ShowDraggedWidth value={setDragged}>
        <CardInUse value={active ? lastUsed : null}>
          <Layer value={shown ? layer : null}>{children}</Layer>
        </CardInUse>
      </ShowDraggedWidth>
    </>
  )
}

// KEEP: Without a minimum height, Chrome 146 leaves the card at the height it had as a window.
const FLOATING_SHELL = 'relative inset-auto h-full min-h-full w-floating-card max-w-full rounded-card shadow-dialog max-phone:w-full max-phone:rounded-none'
const FOCUS_MIN_WIDTH = 640
const FOCUS_MARGIN = 32
const FOCUS_SHELL = 'fixed inset-0 m-auto h-focus-height w-focus-width rounded-card shadow-dialog'
const DRAWING_SHELL = 'fixed inset-0 h-dvh max-h-none w-screen max-w-none pt-topbar-height'
const CARD_BESIDE_DRAWING = 'relative flex h-full w-floating-card flex-none border-l border-line [&>.card]:rounded-none [&>.card]:border-0'
const CHAT_OVER_DRAWING = 'max-phone:absolute max-phone:inset-x-0 max-phone:bottom-0 max-phone:h-2/3 max-phone:w-full max-phone:border-t max-phone:border-l-0 max-phone:bg-surface max-phone:shadow-dialog max-phone:[&>.card]:pt-2.25'

const cardWidths = ({
  panel,
  besideDrawing,
}: {
  panel: HTMLElement
  besideDrawing: boolean
}): PanelSize => {
  const layer = panel.closest<HTMLElement>('.floating-cards')!
  const floating = panel.closest<HTMLElement>(FLOATING_CARD)!
  const open = [...layer.querySelectorAll<HTMLElement>(FLOATING_CARD)]
  const toTheRight = open.length - open.indexOf(floating)

  return {
    now: (besideDrawing ? panel : floating).offsetWidth,
    min: FLOATING_CARDS.minWidth,
    max: widestFloatingCard({
      width: layer.clientWidth,
      cards: open.length,
    }),
    panelsGrowingTogether: besideDrawing ? 1 : toTheRight,
  }
}

function CardBorder({ besideDrawing }: { besideDrawing: boolean }) {
  const showDraggedWidth = useContext(ShowDraggedWidth)
  const {
    saved,
    save,
  } = useCardSize({ field: 'cardWidth' })

  return (
    <Resize
      label="Resize task card"
      edge="left"
      value={saved ?? FLOATING_CARDS.width}
      min={FLOATING_CARDS.minWidth}
      measure={({ panel }) => cardWidths({
        panel,
        besideDrawing,
      })}
      onPreview={({ value }) => showDraggedWidth(value)}
      onCommit={save}
      onReset={() => save({})}
    />
  )
}

function FocusBorder({ showWidth }: { showWidth({ value }: { value: number | null }): void }) {
  const {
    saved,
    save,
  } = useCardSize({ field: 'focusWidth' })

  return (
    <Resize
      label="Resize focused task card"
      edge="inner-right"
      value={saved}
      min={FOCUS_MIN_WIDTH}
      measure={({ panel }) => ({
        now: panel.closest<HTMLElement>(FLOATING_CARD)!.offsetWidth,
        min: FOCUS_MIN_WIDTH,
        max: innerWidth - FOCUS_MARGIN,
        panelsGrowingTogether: 0.5,
      })}
      onPreview={showWidth}
      onCommit={save}
      onReset={() => save({})}
    />
  )
}

const shellOf = ({
  drawing,
  focused,
}: {
  drawing: boolean
  focused: boolean
}) => {
  if (drawing) {
    return DRAWING_SHELL
  }

  return focused ? FOCUS_SHELL : FLOATING_SHELL
}

// After Settings, a window inside the card opens before the card does and would stay behind it.
function raiseWhatIsOpenInside({ card }: { card: HTMLElement }) {
  for (const popover of card.querySelectorAll<HTMLElement>(':popover-open')) {
    popover.hidePopover()
    popover.showPopover()
  }

  for (const dialog of card.querySelectorAll<HTMLDialogElement>('dialog:modal')) {
    dialog.close()
    dialog.showModal()
  }
}

// The same element floats or is the modal, so its chat, its texts and a drawing stay as they are when that changes.
function useModal({
  modal,
  inUse,
}: {
  modal: boolean
  inUse: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(
    () => {
      const element = dialog.current

      if (!element) {
        return
      }

      const focused = document.activeElement
      // Closing gives the focus back to this card, which would put it in use again after another one was opened.
      element.inert = !inUse
      element.close()
      element.inert = false

      if (!modal) {
        element.setAttribute(
          'open',
          '',
        )

        return
      }

      element.showModal()
      // Left alone, the browser moves the focus to the first control inside.
      element.focus({ preventScroll: true })

      if (focused instanceof HTMLElement && element.contains(focused)) {
        focused.focus({ preventScroll: true })
      }

      raiseWhatIsOpenInside({ card: element })
      useModalCard.setState(
        element,
        true,
      )

      return () => useModalCard.setState(
        null,
        true,
      )
    },
    [modal],
  )

  return dialog
}

export function FloatingCard({
  id,
  title,
  ...card
}: {
  id: string
  title: string
  drawing?: ReactNode
  focused: boolean
  chatShown?: boolean
  leave(): void
  children: ReactNode
}) {
  const layer = useContext(Layer)

  return layer && createPortal(
    <OpenCard {...card} id={id} title={title} />,
    layer,
  )
}

function OpenCard({
  id,
  title,
  drawing,
  focused,
  chatShown = false,
  leave,
  children,
}: ComponentProps<typeof FloatingCard>) {
  const { saved: focusWidth } = useCardSize({ field: 'focusWidth' })
  const [
    draggedFocusWidth,
    setDraggedFocusWidth,
  ] = useState<number | null>(null)
  const chosenWidth = draggedFocusWidth ?? focusWidth
  const covered = useCovered()
  const modal = !covered && (!!drawing || focused)
  const inUse = useCardInUse({ id })
  const dialog = useModal({
    modal,
    inUse,
  })
  const backdropPress = useBackdropPress({ close: leave })
  const shell = shellOf({
    drawing: !!drawing,
    focused,
  })

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      style={runtimeStyle(focused && !drawing && chosenWidth !== undefined ? {
        width: `min(${Math.max(
          FOCUS_MIN_WIDTH,
          chosenWidth,
        )}px, calc(100vw - ${FOCUS_MARGIN}px))`,
      } : {})}
      aria-label={title}
      data-floating-card={id}
      className={`pointer-events-auto flex min-w-0 flex-none bg-surface text-ink outline-none backdrop:bg-shadow ${shell}`}
      onCancel={event => {
        // A file picker closed without a file sends the same event from inside.
        if (event.target === event.currentTarget) {
          event.preventDefault()
          leave()
        }
      }}
      // The browser closes a dialog without asking when Escape comes twice in a row.
      onClose={({ currentTarget }) => {
        if (!currentTarget.open) {
          leave()
        }
      }}
      {...(drawing ? {} : backdropPress)}
    >
      {drawing}
      <div className={drawing ? `${CARD_BESIDE_DRAWING} ${CHAT_OVER_DRAWING} ${chatShown ? '' : 'max-phone:hidden'}` : 'contents'}>
        {children}
        {(!!drawing || !focused) && <CardBorder besideDrawing={!!drawing} />}
      </div>
      {focused && !drawing && (
        <FocusBorder showWidth={({ value }) => setDraggedFocusWidth(value)} />
      )}
      {modal && <NewerVersionNotice />}
    </dialog>
  )
}

const addCardEntry = ({ id }: { id: string }) => {
  const entry = history.state?.[CARD_ENTRY]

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
}

export function useBackClosesCard({
  id,
  close,
}: {
  id: string | null
  close({ id }: { id: string }): void
}) {
  const owned = useRef<string | null>(null)
  const goingBack = useRef(false)

  useEffect(
    () => {
      if (id === null) {
        if (owned.current && history.state?.[CARD_ENTRY] === owned.current) {
          goingBack.current = true
          history.back()
        }

        owned.current = null

        return
      }

      owned.current = id

      // The browser goes back later. An entry added before it does would be left again.
      if (!goingBack.current) {
        addCardEntry({ id })
      }
    },
    [id],
  )

  const landed = useEffectEvent(() => {
    const requested = goingBack.current
    goingBack.current = false

    if (id === null || history.state?.[CARD_ENTRY] === id) {
      return
    }

    if (requested) {
      addCardEntry({ id })

      return
    }

    owned.current = null
    close({ id })
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'popstate',
        () => landed(),
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )
}
