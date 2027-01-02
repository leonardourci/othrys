import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type UIEvent } from 'react'
import { createChatFollow, END_ROUNDING_TOLERANCE_PX, watchHistoryFocus } from './chat-follow.ts'
import { MESSAGE_SCROLL } from './comment-motion.ts'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'

const TWO_PICTURES_PX = 408
const PROOF_READING_NUDGE_PX = 8
const PROOF_REMAINING_GUARD_PX = 32
const OPENING_KEYS = new Set([
  'Enter',
  ' ',
])

const rowTopInContent = ({
  element,
  row,
}: {
  element: HTMLElement
  row: HTMLElement
}) => row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop

const remainingBelow = ({ element }: { element: HTMLElement }) =>
  element.scrollHeight - element.clientHeight - element.scrollTop

export function useChatScroll({ followLatest = true }: { followLatest?: boolean } = {}) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [
    reading,
    setReading,
  ] = useState(false)
  const scrollRemainder = useRef(0)
  const anchor = useRef<{
    id: string
    topInContent: number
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
      topInContent: rowTopInContent({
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
  const contentHeight = useRef(0)

  const scrollToEnd = () => {
    const element = scroller.current

    if (!element) {
      return
    }

    if (remainingBelow({ element }) > END_ROUNDING_TOLERANCE_PX) {
      element.scrollTop = element.scrollHeight
      writtenTop.current = element.scrollTop
    }

    follow.recordTop({ top: element.scrollTop })
  }

  const keepAnchor = () => {
    const element = scroller.current
    const held = anchor.current
    const row = held && element?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(held.id)}"]`)

    if (!element || !held || !row) {
      return
    }

    const atEnd = remainingBelow({ element }) <= END_ROUNDING_TOLERANCE_PX
    const wentDown = element.scrollTop - follow.lastTop() > END_ROUNDING_TOLERANCE_PX

    // The reader has just gone to the end, and the browser reports that scroll only with the next frame.
    if (atEnd && wentDown) {
      return
    }

    const rowTop = rowTopInContent({
      element,
      row,
    })
    const moved = rowTop - held.topInContent
    const top = moved < 0 && atEnd
      ? follow.lastTop() : element.scrollTop

    if (Math.abs(moved) >= 1) {
      held.topInContent = rowTop
      const requestedTop = top + moved + scrollRemainder.current
      element.scrollTop = requestedTop
      const rounding = requestedTop - element.scrollTop
      scrollRemainder.current = Math.abs(rounding) < 1 ? rounding : 0
      writtenTop.current = element.scrollTop
      follow.recordTop({ top: element.scrollTop })
    }
  }

  const keepPlace = () => {
    const element = scroller.current

    if (!followLatest || !element?.getClientRects().length) {
      return
    }

    const remaining = remainingBelow({ element })
    const shrankToEnd = element.scrollHeight < contentHeight.current
      && remaining <= END_ROUNDING_TOLERANCE_PX
    contentHeight.current = element.scrollHeight

    if (follow.following() && !shrankToEnd && follow.movedUp({ top: element.scrollTop })) {
      follow.scrolled({
        top: element.scrollTop,
        remaining,
        programmatic: false,
      })
    }

    if (!follow.following() || selectionOrFocusInside.current) {
      keepAnchor()

      if (!follow.following() && remainingBelow({ element }) > PROOF_REMAINING_GUARD_PX) {
        element.scrollTop += PROOF_READING_NUDGE_PX
      }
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

      let appliedGutter = ''
      let appliedWidth = 0

      const fit = () => {
        if (!element.getClientRects().length) {
          appliedGutter = ''
          appliedWidth = 0

          return
        }

        const frame = element.closest<HTMLElement>('.chat-frame')
        const gutterSide = `${(element.offsetWidth - element.clientWidth) / 2}px`

        if (frame && appliedGutter !== gutterSide) {
          appliedGutter = gutterSide
          applyRuntimeStyle({
            element: frame.closest<HTMLElement>('.chat-layout') ?? frame,
            values: { chatScrollbar: gutterSide },
          })
        }

        const width = rows.clientWidth

        if (frame && appliedWidth !== width) {
          appliedWidth = width
          applyRuntimeStyle({
            element: frame,
            values: {
              chatWidth: `${width}px`,
              picturesInRow: width >= TWO_PICTURES_PX ? '2' : '1',
            },
          })
        }

        keepPlace()
      }

      // KEEP: the first report comes after the composer below is drawn, which would then jump to its aligned width.
      fit()
      const sizes = new ResizeObserver(fit)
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

  const stopFollowingOnRowToggle = ({ target }: { target: EventTarget }) => {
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
        stopFollowingOnRowToggle({ target })
      }
    },
    onPointerDown: ({ target }: PointerEvent) => stopFollowingOnRowToggle({ target }),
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
    reading: followLatest && reading,
    handlers,
    toEnd() {
      follow.resume()
      scrollToEnd()
    },
    stopFollowing: follow.stop,
    atRest: () => follow.following() && !selectionOrFocusInside.current,
  }
}

export type ChatScroll = ReturnType<typeof useChatScroll>
