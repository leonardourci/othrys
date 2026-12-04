import type { Page } from 'playwright-core'

interface ChatFrame {
  label: string
  index: number
  top: number
  fromBottom: number
  scrolls: boolean
  away: boolean
  loaded: number
  composer?: {
    top: number
    // Space between the composer and the bottom of the viewport.
    below: number
  }
  rows: {
    id: string
    top: number
    fromBottom: number
    visible: boolean
  }[]
}

interface ChatLog {
  frames: ChatFrame[]
  removed: {
    id: string
    frame: number
  }[]
}

export function recordChatFrames() {
  const log: ChatLog = {
    frames: [],
    removed: [],
  }
  let index = 0
  Object.assign(
    window,
    { chatLog: log },
  )
  let changedSinceFrame = false
  // A viewport resized after the frame painted shows a layout the page has not caught up with yet.
  let paintedViewport = ''
  new MutationObserver(records => {
    changedSinceFrame = true

    for (const record of records) {
      for (const node of record.removedNodes) {
        if (!(node instanceof Element)) {
          continue
        }

        const rows = node.matches('[data-entry-id]') ? [node] : [...node.querySelectorAll('[data-entry-id]')]

        for (const row of rows) {
          log.removed.push({
            id: (row as HTMLElement).dataset.entryId ?? '',
            frame: index,
          })
        }

        if (node.matches('.composer-text') || node.querySelector('.composer-text')) {
          log.removed.push({
            id: 'composer',
            frame: index,
          })
        }
      }
    }
  }).observe(
    document,
    {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    },
  )

  const samplePaintedFrame = ({ data: frameIndex }: MessageEvent<number>) => {
    if (frameIndex !== index || changedSinceFrame || paintedViewport !== `${innerWidth}x${innerHeight}`) {
      return
    }

    for (const chat of document.querySelectorAll<HTMLElement>('[data-titan-workspace][data-active=true] .chat-messages')) {
      const box = chat.getBoundingClientRect()
      const loaded = [...chat.querySelectorAll<HTMLElement>('[data-entry-id]')]

      if (!loaded.length) {
        continue
      }

      const rows = loaded.flatMap(row => {
        const bounds = row.getBoundingClientRect()
        const id = row.dataset.entryId
        const onScreen = bounds.bottom > box.top && bounds.top < box.bottom && bounds.height > 0

        if (id === undefined || !onScreen) {
          return []
        }

        return [
          {
            id,
            top: bounds.top - box.top,
            fromBottom: -Math.round(box.bottom - bounds.bottom),
            visible: row.checkVisibility({ contentVisibilityAuto: true }),
          },
        ]
      })

      const composer = chat.closest('.chat-frame')?.querySelector(':scope > .composer')
        ?.getBoundingClientRect()

      log.frames.push({
        composer: composer && {
          top: composer.top,
          below: innerHeight - composer.bottom,
        },
        label: chat.getAttribute('aria-label') ?? '',
        index,
        top: chat.scrollTop,
        fromBottom: chat.scrollHeight - chat.clientHeight - chat.scrollTop,
        scrolls: chat.scrollHeight > chat.clientHeight + 1,
        away: chat.dataset.away === 'true',
        loaded: loaded.length,
        rows,
      })
    }
  }

  const afterPaint = new MessageChannel()
  afterPaint.port1.onmessage = samplePaintedFrame

  const frame = () => {
    index++
    changedSinceFrame = false
    paintedViewport = `${innerWidth}x${innerHeight}`
    afterPaint.port2.postMessage(index)
    requestAnimationFrame(frame)
  }

  requestAnimationFrame(frame)
}

export const chatLog = async ({
  page,
  label,
  since = 0,
}: {
  page: Page
  label: string
  since?: number
}) => {
  return page.evaluate(
    ({
      chatLabel,
      sinceFrame,
    }) => {
      const log = (window as unknown as { chatLog: ChatLog }).chatLog

      return {
        frames: log.frames.filter(frame => frame.label === chatLabel && frame.index >= sinceFrame),
        removed: log.removed.filter(row => row.frame >= sinceFrame),
      }
    },
    {
      chatLabel: label,
      sinceFrame: since,
    },
  )
}

export const lastSampledFrame = ({ page }: { page: Page }) => page.evaluate(() => {
  const { frames } = (window as unknown as { chatLog: ChatLog }).chatLog

  return frames.at(-1)?.index ?? 0
})

const shifts = ({
  before,
  after,
  edge,
}: {
  before: ChatFrame
  after: ChatFrame
  edge: 'top' | 'fromBottom'
}) => after.rows.flatMap(row => {
  const previous = before.rows.find(candidate => candidate.id === row.id)

  return previous ? [row[edge] - previous[edge]] : []
})

export const jumps = ({
  frames,
  direction,
  edge = 'top',
}: {
  frames: ChatFrame[]
  direction: 'up' | 'down' | 'still'
  edge?: 'top' | 'fromBottom'
}) => frames.slice(1).flatMap((
  after,
  index,
) => {
  const before = frames[index]

  if (!before) {
    return []
  }

  const moved = shifts({
    before,
    after,
    edge,
  })

  if (!moved.length) {
    return []
  }

  const least = Math.min(...moved)
  const most = Math.max(...moved)
  const apart = most - least > 1
  const movedUp = least < -1
  const movedDown = most > 1
  const movedUnexpectedly = (direction !== 'up' && movedDown) || (direction !== 'down' && movedUp)
  const olderPageArrived = after.loaded > before.loaded
  const expectedMovement = before.top - after.top
  const movedWithScroll = Math.abs(least - expectedMovement) <= 1
    && Math.abs(most - expectedMovement) <= 1
  const detachedFromScroll = direction !== 'still' && !olderPageArrived && !movedWithScroll

  return apart || movedUnexpectedly || detachedFromScroll
    ? [`frame ${after.index}: rows moved ${least}..${most} scrolling ${direction}, scroll moved ${expectedMovement}px`]
    : []
})

export const scrolledBack = ({
  frames,
  direction,
}: {
  frames: ChatFrame[]
  direction: 'up' | 'down'
}) => frames.slice(1).flatMap((
  after,
  index,
) => {
  const before = frames[index]

  if (!before) {
    return []
  }

  const moved = after.top - before.top
  const back = direction === 'up' ? moved > 0 : moved < 0
  const olderPageArrived = after.loaded > before.loaded

  return back && !olderPageArrived ? [`frame ${after.index}: scrolled ${moved}px scrolling ${direction}`] : []
})

export const blanks = ({ frames }: { frames: ChatFrame[] }) => frames.flatMap(frame => frame.rows
  .filter(row => !row.visible)
  .map(row => `frame ${frame.index}: ${row.id}`))

// Frames where the composer left the bottom of the viewport or was missing.
export const composerMoves = ({ frames }: { frames: ChatFrame[] }) => frames.flatMap(frame => {
  const below = frames[0]?.composer?.below

  return frame.composer && below !== undefined && Math.abs(frame.composer.below - below) <= 1
    ? []
    : [`frame ${frame.index}: composer ${frame.composer ? `${frame.composer.below}px` : 'missing'} above the bottom`]
})

export const offEnd = ({ frames }: { frames: ChatFrame[] }) => frames
  .filter(frame => frame.fromBottom > 1)
  .map(frame => `frame ${frame.index}: ${frame.fromBottom}px from the end`)
