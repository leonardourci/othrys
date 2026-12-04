import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type UIEvent } from 'react'
import { createChatFollow, watchHistoryFocus } from './chat-follow.ts'
import { MESSAGE_SCROLL } from './comment-motion.ts'

const OPENING_KEYS = new Set([
  'Enter',
  ' ',
])

// A row's place in the scrolled content, which the reader's own scrolling never changes.
const contentTop = ({
  element,
  row,
}: {
  element: HTMLElement
  row: HTMLElement
}) => row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop

export function useChatScroll() {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [
    reading,
    setReading,
  ] = useState(false)
  const scrollRemainder = useRef(0)
  const anchor = useRef<{
    id: string
    top: number
  }>(undefined)

  const rememberAnchor = () => {
    const element = scroller.current

    if (!element) {
      return
    }

    const top = element.getBoundingClientRect().top
    const rows = element.querySelectorAll<HTMLElement>('[data-entry-id]')
    const first = [...rows].find(row => row.getBoundingClientRect().bottom > top)
    const id = first?.dataset.entryId
    anchor.current = first && id !== undefined ? {
      id,
      top: contentTop({
        element,
        row: first,
      }),
    } : undefined
  }

  const selectionOrFocusInside = useRef(false)
  const [follow] = useState(() => createChatFollow({
    changed: ({ away }) => {
      setReading(away)

      if (!away && !selectionOrFocusInside.current) {
        anchor.current = undefined
        scrollRemainder.current = 0
      } else if (!anchor.current) {
        rememberAnchor()
      }
    },
  }))
  const writtenTop = useRef<number>(undefined)

  const scrollToEnd = () => {
    const element = scroller.current

    if (element) {
      element.scrollTop = element.scrollHeight
      writtenTop.current = element.scrollTop
    }
  }

  const keepAnchor = () => {
    const element = scroller.current
    const held = anchor.current
    const row = held && element?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(held.id)}"]`)

    if (!element || !held || !row) {
      return
    }

    const rowTop = contentTop({
      element,
      row,
    })
    const moved = rowTop - held.top

    if (Math.abs(moved) >= 1) {
      held.top = rowTop
      // Carry rounding across reading anchors so successive prepends do not accumulate drift.
      const requestedTop = element.scrollTop + moved + scrollRemainder.current
      element.scrollTop = requestedTop
      const rounding = requestedTop - element.scrollTop
      scrollRemainder.current = Math.abs(rounding) < 1 ? rounding : 0
      writtenTop.current = element.scrollTop
    }
  }

  const keepPlace = () => {
    if (!follow.following() || selectionOrFocusInside.current) {
      keepAnchor()
    } else {
      scrollToEnd()
    }
  }

  useLayoutEffect(keepPlace)
  useLayoutEffect(
    () => {
      const element = scroller.current
      const rows = content.current

      if (!element || !rows) {
        return
      }

      const sizes = new ResizeObserver(() => {
        const frame = element.closest<HTMLElement>('.chat-frame')
        const gutterSide = `${(element.offsetWidth - element.clientWidth) / 2}px`

        if (frame && frame.style.getPropertyValue('--chat-scrollbar') !== gutterSide) {
          frame.style.setProperty(
            '--chat-scrollbar',
            gutterSide,
          )
        }

        keepPlace()
      })
      sizes.observe(element)
      sizes.observe(rows)
      element.addEventListener(
        MESSAGE_SCROLL,
        follow.stop,
      )

      return () => {
        sizes.disconnect()
        element.removeEventListener(
          MESSAGE_SCROLL,
          follow.stop,
        )
      }
    },
    [],
  )
  useEffect(
    () => watchHistoryFocus({
      host: () => content.current?.querySelector('.messages'),
      changed: ({ selected }) => {
        if (selected && !selectionOrFocusInside.current) {
          rememberAnchor()
        }

        selectionOrFocusInside.current = selected

        if (!selected) {
          keepPlace()
        }
      },
    }),
    [],
  )

  // Opening a tool or thinking row moves no scroll, so it leaves the end itself.
  const expandRow = ({ target }: { target: EventTarget }) => {
    if (target instanceof Element && target.closest('summary')) {
      follow.stop()
    }
  }

  const handlers = {
    onKeyDown: ({
      target,
      key,
    }: KeyboardEvent) => {
      if (OPENING_KEYS.has(key)) {
        expandRow({ target })
      }
    },
    onPointerDown: ({ target }: PointerEvent) => expandRow({ target }),
    onScroll: ({ currentTarget }: UIEvent<HTMLElement>) => {
      const {
        scrollTop,
        scrollHeight,
        clientHeight,
      } = currentTarget
      const programmatic = writtenTop.current === scrollTop
      writtenTop.current = undefined
      follow.scrolled({
        top: scrollTop,
        remaining: scrollHeight - scrollTop - clientHeight,
        programmatic,
      })

      if (!programmatic && (!follow.following() || selectionOrFocusInside.current)) {
        rememberAnchor()
      }
    },
  }

  return {
    scroller,
    content,
    reading,
    handlers,
    toEnd() {
      follow.resume()
      scrollToEnd()
    },
    stopFollowing: follow.stop,
  }
}

export type ChatScroll = ReturnType<typeof useChatScroll>
