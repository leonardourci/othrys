// The events after which the messages may have gained or lost the owner's focus or selection. Chrome reports a
// focused control that is removed with focusout alone.
const HISTORY_FOCUS_EVENTS = [
  'selectionchange',
  'focusin',
  'focusout',
]
export const END_ROUNDING_TOLERANCE_PX = 1

export function createChatFollow({ changed }: { changed({ away }: { away: boolean }): void }) {
  let following = true
  let lastTop = 0
  const movedUp = ({ top }: { top: number }) => top < lastTop

  const follow = ({ on }: { on: boolean }) => {
    if (following === on) {
      return
    }

    following = on
    changed({ away: !following })
  }

  return {
    following: () => following,
    stop: () => follow({ on: false }),
    resume: () => follow({ on: true }),
    movedUp,
    lastTop: () => lastTop,
    recordTop({ top }: { top: number }) {
      lastTop = top
    },
    scrolled({
      top,
      remaining,
      programmatic,
    }: {
      top: number
      remaining: number
      programmatic: boolean
    }) {
      const wentUp = movedUp({ top })
      const wentDown = top > lastTop
      lastTop = top

      if (programmatic) {
        return
      }

      if (wentUp && remaining > 0) {
        follow({ on: false })
      } else if (wentDown && remaining <= END_ROUNDING_TOLERANCE_PX) {
        follow({ on: true })
      }
    },
  }
}

export function watchHistoryFocus({
  host,
  changed,
}: {
  host(): Element | null | undefined
  changed({ selected }: { selected: boolean }): void
}): () => void {
  let enteredWithVisibleFocus = false

  const update = (event: Event) => {
    const messages = host()
    const containsFocus = ({ target }: { target: EventTarget | null }) =>
      target instanceof Node && !!messages?.contains(target)
    let focusTarget: EventTarget | null = document.activeElement

    if (event instanceof FocusEvent) {
      focusTarget = event.type === 'focusout' ? event.relatedTarget : event.target

      if (!containsFocus({ target: focusTarget })) {
        enteredWithVisibleFocus = false
      } else if (event.type === 'focusin' && !containsFocus({ target: event.relatedTarget })) {
        enteredWithVisibleFocus = focusTarget instanceof Element && focusTarget.matches(':focus-visible')
      }
    }

    const selection = document.getSelection()
    const anchorInside = messages?.contains(selection?.anchorNode ?? null)
    const focusInside = messages?.contains(selection?.focusNode ?? null)
    const inside = anchorInside || focusInside
    const selecting = !!inside && !selection?.isCollapsed
    const focusHolds = enteredWithVisibleFocus && containsFocus({ target: focusTarget })
    changed({ selected: focusHolds || selecting })
  }

  for (const type of HISTORY_FOCUS_EVENTS) {
    document.addEventListener(
      type,
      update,
    )
  }

  return () => {
    for (const type of HISTORY_FOCUS_EVENTS) {
      document.removeEventListener(
        type,
        update,
      )
    }
  }
}
