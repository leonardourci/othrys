import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FLOATING_CARDS, floatingCardsFitting, widestFloatingCard } from '#web-shared/card-sizing.ts'
import { useCovered } from '#web-shared/covered.tsx'
import { Resize, type PanelSize } from '#web-shared/ui/resize.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useCardSize } from './presentation.ts'

const TWO_PLACES_FROM = 1800
const THREE_PLACES_FROM = 2400
const FLOATING_CARD = '[data-floating-card]'
const MESSAGE_BOX = '.composer-text'
const OWN_ESCAPE = 'dialog, [popover], [role=menu], [role=listbox]'
const CARD_ENTRY = 'floatingCard'

export function plainEscape({ event }: { event: KeyboardEvent }): boolean {
  const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
  const owned = event.target instanceof Element && !!event.target.closest(OWN_ESCAPE)

  return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !modified && !owned
}

const Layer = createContext<HTMLElement | null>(null)
const CardInUse = createContext<string | null>(null)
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
          if (!plainEscape({ event }) || !layer.querySelector(FLOATING_CARD)) {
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
        className="floating-cards pointer-events-none absolute inset-0 z-5 flex justify-end gap-3 overflow-hidden p-2 max-phone:fixed max-phone:z-75 max-phone:p-0 [&[hidden]]:hidden"
      />
      <ShowDraggedWidth value={setDragged}>
        <CardInUse value={active ? lastUsed : null}>
          <Layer value={shown ? layer : null}>{children}</Layer>
        </CardInUse>
      </ShowDraggedWidth>
    </>
  )
}

const DRAWING_SHELL = 'fixed inset-x-0 top-topbar-height bottom-0 max-phone:top-0'
// KEEP: Every Titan floats its cards in a layer of its own at the same height, so a card of a later Titan would cover the drawing.
const HIDDEN_BY_DRAWING_IN_USE = '[.workspace-track:has([data-drawing-in-use])_&:not([data-drawing-in-use])]:invisible'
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

export function FloatingCard({
  id,
  title,
  drawing,
  chatShown = false,
  children,
}: {
  id: string
  title: string
  drawing?: ReactNode
  chatShown?: boolean
  children: ReactNode
}) {
  const layer = useContext(Layer)
  const inUse = useContext(CardInUse) === id

  if (!layer) {
    return null
  }

  return createPortal(
    <div
      role="dialog"
      aria-label={title}
      data-floating-card={id}
      data-drawing-in-use={(drawing && inUse) || undefined}
      className={`pointer-events-auto flex min-w-0 flex-none bg-surface ${HIDDEN_BY_DRAWING_IN_USE} ${drawing ? DRAWING_SHELL : 'relative h-full w-floating-card max-w-full rounded-card shadow-dialog max-phone:w-full max-phone:rounded-none'}`}
    >
      {drawing}
      <div className={drawing ? `${CARD_BESIDE_DRAWING} ${CHAT_OVER_DRAWING} ${chatShown ? '' : 'max-phone:hidden'}` : 'contents'}>
        {children}
        <CardBorder besideDrawing={!!drawing} />
      </div>
    </div>,
    layer,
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
