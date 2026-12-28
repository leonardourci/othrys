import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'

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

export interface Scroll {
  x: number
  y: number
  selector?: string
  top?: number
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
  choice?: {
    key: string
    text: string
  }
  escape?: boolean
  toggle?: boolean
  placed?: boolean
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
    othrysPlaced: placed,
  } = data as {
    othrysScroll?: Partial<Record<keyof Scroll, unknown>>
    othrysPlace?: Partial<Record<keyof Place, unknown>>
    othrysChoice?: {
      key?: unknown
      text?: unknown
    }
    othrysEscape?: unknown
    othrysToggle?: unknown
    othrysPlaced?: unknown
  }
  const selector = words({ value: place?.selector })

  return {
    scroll: typeof scroll?.x === 'number' && typeof scroll.y === 'number' ? {
      x: scroll.x,
      y: scroll.y,
      ...(typeof scroll.top === 'number' ? {
        selector: words({ value: scroll.selector }),
        top: scroll.top,
      } : {}),
    } : undefined,
    place: selector ? {
      selector,
      words: words({ value: place?.words }) || selector,
    } : undefined,
    choice: typeof choice?.key === 'string' && typeof choice.text === 'string' ? {
      // Repair malformed UTF-16 before the key reaches URI encoding.
      key: new TextDecoder(
        'utf-8',
        { ignoreBOM: true },
      ).decode(new TextEncoder().encode(words({ value: choice.key }))),
      text: words({ value: choice.text }).replace(
        /\s+/g,
        ' ',
      ),
    } : undefined,
    escape: escape === true,
    toggle: toggle === true,
    placed: placed === true,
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
  onPlaced,
  onPlace,
  onChoice,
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
  scroll?: RefObject<Scroll>
  onPlaced?(): void
  onPlace?({ place }: { place: Place }): void
  onChoice?({
    key,
    text,
  }: {
    key: string
    text: string
  }): void
  onEscape?(): void
  onToggle?(): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const ownScroll = useRef<Scroll>({
    x: 0,
    y: 0,
  })
  const scrolled = scroll ?? ownScroll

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

    if (said.choice) {
      onChoice?.(said.choice)
    }

    if (said.escape) {
      onEscape?.()
    }

    if (said.toggle) {
      onToggle?.()
    }

    if (said.placed) {
      onPlaced?.()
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
