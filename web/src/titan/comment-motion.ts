export const COMMENT_FOCUS = 'othrys-comment-focus'
export const COMMENT_REVEAL = 'othrys-comment-reveal'
// The owner asked for the passage, so a chat that follows new messages counts this scroll as theirs.
export const MESSAGE_SCROLL = 'othrys-message-scroll'

export function scrollMessage({
  host,
  bounds,
  center = false,
  finished,
}: {
  host: HTMLElement
  bounds: DOMRect
  center?: boolean
  finished?(): void
}) {
  const scroller = host.closest('.thread')

  if (!scroller) {
    finished?.()

    return
  }

  const viewport = scroller.getBoundingClientRect()
  const padding = Math.min(
    3 * bounds.height,
    viewport.height / 3,
  )
  const above = bounds.top - viewport.top - padding
  const below = bounds.bottom - viewport.bottom + padding
  let delta = Math.max(
    0,
    below,
  )

  if (above < 0) {
    delta = above
  }

  if (center) {
    delta = bounds.top - viewport.top - (viewport.height - bounds.height) / 2
  }

  const top = Math.max(
    0,
    Math.min(
      scroller.scrollTop + delta,
      scroller.scrollHeight - scroller.clientHeight,
    ),
  )

  if (Math.abs(top - scroller.scrollTop) >= 1) {
    scroller.dispatchEvent(new Event(MESSAGE_SCROLL))
  }

  scroller.scrollTo({ top })
  finished?.()
}
