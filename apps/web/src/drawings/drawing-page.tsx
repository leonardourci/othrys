import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import type { Scheme } from '#drawings/model.ts'
import { stepsFrom, type Step } from '#drawings/steps.ts'

const LOCKED_IN = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox'
const LONGEST_WORDS = 2000
export const PLACE_LOST = 'This part of the drawing did not open again'

export interface Place {
  selector: string
  words: string
  inside?: string
  steps?: Step[]
}

export interface Mark extends Pick<Place, 'selector' | 'words'> {
  number: number
}

export interface ShownPlace extends Pick<Place, 'selector' | 'words' | 'steps'> {
  // KEEP: A place that does not show then stays unshown, instead of loading the page fresh.
  keepsPage?: boolean
  pressedAt: number
}

export interface Choice {
  key: string
  text: string
  place: Place
}

interface Revealed extends Partial<Pick<ShownPlace, 'pressedAt'>> {
  shown: boolean
}

interface Base {
  scheme: Scheme
  commenting?: boolean
  marks?: Mark[]
}

export interface Scroll {
  x: number
  y: number
  selector?: string
  top?: number
}

export const words = ({ value }: { value: unknown }) => typeof value === 'string'
  ? value.trim().slice(
    0,
    LONGEST_WORDS,
  ) : ''

export function placeFrom({ value }: { value: unknown }): Place | undefined {
  if (typeof value !== 'object' || value === null) {
    return
  }

  const place = value as Partial<Record<keyof Place, unknown>>
  const selector = words({ value: place.selector })

  return selector ? {
    selector,
    words: words({ value: place.words }) || selector,
    inside: words({ value: place.inside }) || undefined,
    steps: stepsFrom({ value: place.steps }),
  } : undefined
}

// KEEP: A browser keeps a drawing for a year with the script it had, and older ones answer only yes or no.
function revealedFrom({ value }: { value: unknown }): Revealed | undefined {
  if (typeof value === 'boolean') {
    return { shown: value }
  }

  const {
    pressedAt,
    shown,
  } = (value ?? {}) as Partial<Record<keyof Revealed, unknown>>

  return typeof pressedAt === 'number' && typeof shown === 'boolean' ? {
    pressedAt,
    shown,
  } : undefined
}

// The page is an agent's: whatever it says is checked, and only ever becomes a place or words the owner sees before they send.
function saidByPage({ data }: { data: unknown }): {
  scroll?: Scroll
  place?: Place
  choice?: Choice
  escape?: boolean
  toggle?: boolean
  composer?: boolean
  placed?: boolean
  revealed?: Revealed
} {
  if (typeof data !== 'object' || data === null) {
    return {}
  }

  const {
    othrysScroll: scroll,
    othrysPlace: place,
    othrysChoice: choice,
    othrysEscape: escape,
    othrysToggle: toggle,
    othrysComposer: composer,
    othrysPlaced: placed,
    othrysRevealed: revealed,
  } = data as {
    othrysScroll?: Partial<Record<keyof Scroll, unknown>>
    othrysPlace?: unknown
    othrysChoice?: Partial<Record<keyof Choice, unknown>>
    othrysEscape?: unknown
    othrysToggle?: unknown
    othrysComposer?: unknown
    othrysPlaced?: unknown
    othrysRevealed?: unknown
  }
  const chosenAt = placeFrom({ value: choice?.place })

  return {
    scroll: typeof scroll?.x === 'number' && typeof scroll.y === 'number' ? {
      x: scroll.x,
      y: scroll.y,
      ...(typeof scroll.top === 'number' ? {
        selector: words({ value: scroll.selector }),
        top: scroll.top,
      } : {}),
    } : undefined,
    place: placeFrom({ value: place }),
    choice: chosenAt && typeof choice?.key === 'string' && typeof choice.text === 'string' ? {
      key: words({ value: choice.key }).toWellFormed(),
      text: words({ value: choice.text }).replace(
        /\s+/g,
        ' ',
      ),
      place: chosenAt,
    } : undefined,
    escape: escape === true,
    toggle: toggle === true,
    composer: composer === true,
    placed: placed === true,
    revealed: revealedFrom({ value: revealed }),
  }
}

export function DrawingPage({
  title,
  address,
  base,
  className = '',
  still = false,
  shownPlace,
  coversBottom = false,
  scroll,
  onPageOpened,
  onPlaced,
  onPlace,
  onChoice,
  onLost,
  onEscape,
  onToggle,
  onComposer,
}: {
  title: string
  address: string
  base: Base
  className?: string
  still?: boolean
  shownPlace?: ShownPlace
  coversBottom?: boolean
  scroll?: RefObject<Scroll>
  onPageOpened?(): void
  onPlaced?(): void
  onPlace?({ place }: { place: Place }): void
  onChoice?({ choice }: { choice: Choice }): void
  onLost?(): void
  onEscape?(): void
  onToggle?(): void
  onComposer?(): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const ownScroll = useRef<Scroll>({
    x: 0,
    y: 0,
  })
  const scrolled = scroll ?? ownScroll
  const loaded = useRef<string>(undefined)
  const lastAsked = useRef<number>(undefined)
  const unansweredReveal = useRef<ShownPlace>(undefined)

  const tell = ({
    scrollTo,
    keepAboveChat,
    reveal,
  }: {
    scrollTo?: Scroll
    keepAboveChat?: Place
    reveal?: ShownPlace
  } = {}) => {
    // KEEP: the page has no origin of its own, so it can only be reached with '*'.
    frame.current?.contentWindow?.postMessage(
      {
        othrys: {
          ...base,
          hasComposer: !!onComposer,
          scrollTo,
          keepAboveChat,
          reveal,
        },
      },
      '*',
    )
  }

  const hear = useEffectEvent(({
    source,
    data,
  }: MessageEvent) => {
    if (source !== frame.current?.contentWindow) {
      return
    }

    const said = saidByPage({ data })

    if (said.scroll) {
      scrolled.current = said.scroll
    }

    if (said.place && base.commenting) {
      onPlace?.({ place: said.place })

      if (coversBottom) {
        tell({ keepAboveChat: said.place })
      }
    }

    if (said.choice) {
      onChoice?.({ choice: said.choice })
    }

    if (said.escape) {
      onEscape?.()
    }

    if (said.toggle) {
      onToggle?.()
    }

    const ownerIsInPage = document.activeElement === frame.current

    if (said.composer && ownerIsInPage) {
      onComposer?.()
    }

    if (said.placed) {
      onPlaced?.()
    }

    // An earlier press can still be answered after a later one asked for another place.
    const lastPress = unansweredReveal.current?.pressedAt
    const answersLastPress = lastPress !== undefined
      && (said.revealed?.pressedAt ?? lastPress) === lastPress

    if (said.revealed && answersLastPress && loaded.current === address) {
      unansweredReveal.current = undefined

      if (!said.revealed.shown) {
        onLost?.()
      }
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'message',
        event => hear(event),
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )
  const marks = JSON.stringify(base.marks ?? [])
  useEffect(
    () => tell(),
    [
      base.scheme,
      base.commenting,
      marks,
    ],
  )

  useEffect(
    () => {
      if (!shownPlace || shownPlace.pressedAt === lastAsked.current) {
        return
      }

      lastAsked.current = shownPlace.pressedAt
      unansweredReveal.current = shownPlace

      if (loaded.current === address) {
        tell({ reveal: shownPlace })
      }
    },
    [shownPlace?.pressedAt],
  )

  return (
    <iframe
      ref={frame}
      src={address}
      name={base.scheme}
      aria-label={title}
      sandbox={LOCKED_IN}
      tabIndex={still ? -1 : undefined}
      data-scheme={base.scheme}
      className={`border-0 bg-surface data-[scheme=dark]:scheme-dark data-[scheme=light]:scheme-light ${className}`}
      onLoad={() => {
        loaded.current = address
        tell({
          scrollTo: scrolled.current,
          reveal: unansweredReveal.current,
        })
        onPageOpened?.()
      }}
    />
  )
}
