// How long after the owner's last input, or the last scroll that continued it while away, a scroll still counts as
// theirs.
const OWNER_SCROLL_MS = 1000
// How near the bottom an owner's scroll resumes following.
const RESUME_DISTANCE_PX = 40
// The events after which the messages may have gained or lost the owner's focus or selection. Chrome reports a
// focused control that is removed with focusout alone.
const HISTORY_FOCUS_EVENTS = [
  'selectionchange',
  'focusin',
  'focusout',
]

export function createChatFollow({ changed }: { changed({ away }: { away: boolean }): void }) {
  let following = true
  let lastTop = 0
  let inputAt = -Infinity
  const report = () => changed({ away: !following })

  const stop = () => {
    following = false
    inputAt = -Infinity
    report()
  }

  return {
    following: () => following,
    input({ at }: { at: number }) {
      inputAt = at
    },
    stop,
    // Opening a tool or thinking row moves no scroll, so it stops following itself, and still counts as owner input.
    expand({ at }: { at: number }) {
      stop()
      inputAt = at
    },
    resume() {
      following = true
      report()
    },
    scrolled({
      at,
      top,
      remaining,
      programmatic = false,
    }: {
      at: number
      top: number
      remaining: number
      programmatic?: boolean
    }) {
      const owner = !programmatic && at - inputAt < OWNER_SCROLL_MS
      const movedAway = remaining > 0 && top < lastTop
      lastTop = top

      if (owner) {
        const continuesOwnerScroll = !following

        if (continuesOwnerScroll) {
          inputAt = at
        }

        if (movedAway) {
          following = false
        } else if (remaining < RESUME_DISTANCE_PX) {
          following = true
        }
      }

      report()
    },
  }
}

// Whether focus or a selection inside the messages holds the view, reported after each event that may change it.
export function watchHistoryFocus({
  host,
  changed,
}: {
  host(): Element | null | undefined
  changed({ selected }: { selected: boolean }): void
}): () => void {
  // A tap or click focuses the messages too, so only keyboard or editing focus entering them holds the view.
  let focusHolds = false

  const holdFocus = ({ event }: { event: FocusEvent }) => {
    const messages = host()
    const {
      target,
      relatedTarget,
    } = event
    const inside = ({ node }: { node: EventTarget | null }) =>
      node instanceof Node && !!messages?.contains(node)

    if (event.type === 'focusout') {
      // The focusin that follows reports the new target.
      if (!relatedTarget) {
        focusHolds = false
      }
    } else if (!inside({ node: target })) {
      focusHolds = false
    } else if (!inside({ node: relatedTarget })) {
      focusHolds = target instanceof Element && target.matches(':focus-visible')
    }
  }

  const update = (event: Event) => {
    if (event instanceof FocusEvent) {
      holdFocus({ event })
    }

    const messages = host()
    const selection = document.getSelection()
    const anchorInside = messages?.contains(selection?.anchorNode ?? null)
    const focusInside = messages?.contains(selection?.focusNode ?? null)
    const inside = anchorInside || focusInside
    const selecting = !!inside && !selection?.isCollapsed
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
