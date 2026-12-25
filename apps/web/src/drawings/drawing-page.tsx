import { useEffect, useEffectEvent, useRef } from 'react'

const LOCKED_IN = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox'
const LONGEST_WORDS = 2000

export type Scheme = 'light' | 'dark'

export interface Mark {
  selector: string
  number: number
}

export interface Place {
  selector: string
  words: string
}

interface Base {
  scheme: Scheme
  commenting?: boolean
  marks?: Mark[]
}

interface Scroll {
  x: number
  y: number
}

const words = ({ value }: { value: unknown }) => typeof value === 'string'
  ? value.trim().slice(
    0,
    LONGEST_WORDS,
  ) : ''

// The page is an agent's: whatever it says is checked, and only ever becomes a place or words the owner sees before they send.
function saidByPage({ data }: { data: unknown }): {
  scroll?: Scroll
  place?: Place
  answer?: string
  escape?: boolean
  toggle?: boolean
} {
  if (typeof data !== 'object' || data === null) {
    return {}
  }

  const {
    othrysScroll: scroll,
    othrysPlace: place,
    othrysAnswer: answer,
    othrysEscape: escape,
    othrysToggle: toggle,
  } = data as {
    othrysScroll?: Partial<Record<keyof Scroll, unknown>>
    othrysPlace?: Partial<Record<keyof Place, unknown>>
    othrysAnswer?: unknown
    othrysEscape?: unknown
    othrysToggle?: unknown
  }
  const selector = words({ value: place?.selector })

  return {
    scroll: typeof scroll?.x === 'number' && typeof scroll.y === 'number' ? {
      x: scroll.x,
      y: scroll.y,
    } : undefined,
    place: selector ? {
      selector,
      words: words({ value: place?.words }) || selector,
    } : undefined,
    answer: words({ value: answer }) || undefined,
    escape: escape === true,
    toggle: toggle === true,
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
  onPlace,
  onAnswer,
  onEscape,
  onToggle,
}: {
  title: string
  address: string
  base: Base
  className?: string
  still?: boolean
  shownPlace?: {
    selector: string
    at: number
  }
  coversBottom?: boolean
  onPlace?({ place }: { place: Place }): void
  onAnswer?({ text }: { text: string }): void
  onEscape?(): void
  onToggle?(): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const scrolled = useRef<Scroll>({
    x: 0,
    y: 0,
  })

  const tell = ({
    scrollTo,
    reveal,
    coversBottom: covered,
  }: {
    scrollTo?: Scroll
    reveal?: string
    coversBottom?: boolean
  } = {}) => {
    // KEEP: the page has no origin of its own, so it can only be reached with '*'.
    frame.current?.contentWindow?.postMessage(
      {
        othrys: {
          ...base,
          scrollTo,
          reveal,
          coversBottom: covered,
        },
      },
      '*',
    )
    frame.current?.contentWindow?.postMessage(
      {
        type: 'lavish:setAnnotationMode',
        enabled: base.commenting === true,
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
        tell({
          reveal: said.place.selector,
          coversBottom,
        })
      }
    }

    if (said.answer) {
      onAnswer?.({ text: said.answer })
    }

    if (said.escape) {
      onEscape?.()
    }

    if (said.toggle) {
      onToggle?.()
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
      if (shownPlace) {
        tell({ reveal: shownPlace.selector })
      }
    },
    [shownPlace?.at],
  )

  return (
    <iframe
      ref={frame}
      src={address}
      aria-label={title}
      sandbox={LOCKED_IN}
      tabIndex={still ? -1 : undefined}
      data-scheme={base.scheme}
      className={`border-0 bg-surface data-[scheme=dark]:scheme-dark data-[scheme=light]:scheme-light ${className}`}
      onLoad={() => tell({
        scrollTo: scrolled.current,
        reveal: shownPlace?.selector,
      })}
    />
  )
}
