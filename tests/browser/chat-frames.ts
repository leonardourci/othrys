import type { Page } from 'playwright-core'

// One painted frame of one chat: where it is scrolled and where each row on screen sits.
export interface ChatFrame {
  label: string
  // The page's frame number, shared by every chat painted in it.
  index: number
  top: number
  fromBottom: number
  scrolls: boolean
  away: boolean
  // How many rows are loaded, which grows when an older page arrives above.
  loaded: number
  // Rows on screen as [entry id, top from the chat's top edge, painted]. A row the browser skipped painting while on
  // screen is a blank.
  rows: [string, number, boolean][]
}

interface ChatLog {
  frames: ChatFrame[]
  // Rows that left the page, with the frame count when they did.
  removed: {
    id: string
    frame: number
  }[]
}

// Runs in the page before it loads: samples every painted frame of each chat in the active Titan and records each
// row removed from the page.
export function recordChats() {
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

  const samplePaintedFrame = () => {
    if (changedSinceFrame) {
      return
    }

    for (const chat of document.querySelectorAll<HTMLElement>('[data-titan-workspace][data-active=true] .chat-messages')) {
      const box = chat.getBoundingClientRect()
      const loaded = [...chat.querySelectorAll<HTMLElement>('[data-entry-id]')]
      const rows = loaded.flatMap(row => {
        const bounds = row.getBoundingClientRect()
        const id = row.dataset.entryId
        const onScreen = bounds.bottom > box.top && bounds.top < box.bottom && bounds.height > 0

        return id === undefined || !onScreen ? [] : [
          [
            id,
            Math.round((bounds.top - box.top) * 10) / 10,
            row.checkVisibility({ contentVisibilityAuto: true }),
          ] as [string, number, boolean],
        ]
      })

      log.frames.push({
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
    afterPaint.port2.postMessage(null)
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
  // A frame index from mark: only frames painted after it.
  since?: number
}) => {
  const log = await page.evaluate(() => (window as unknown as { chatLog: ChatLog }).chatLog)

  return {
    frames: log.frames.filter(frame => frame.label === label && frame.index > since),
    removed: log.removed.filter(row => row.frame > since),
  }
}

// The frame index now, to read only what happens after it.
export const mark = ({ page }: { page: Page }) => page.evaluate(() => {
  const { frames } = (window as unknown as { chatLog: ChatLog }).chatLog

  return frames.at(-1)?.index ?? 0
})

const shifts = ({
  before,
  after,
}: {
  before: ChatFrame
  after: ChatFrame
}) => after.rows.flatMap(([
  id,
  top,
]) => {
  const was = before.rows.find(row => row[0] === id)

  return was ? [top - was[1]] : []
})

// Frames where the rows on screen moved against the scroll, or moved apart from one another, described for a failure.
export const jumps = ({
  frames,
  direction,
}: {
  frames: ChatFrame[]
  // up: the owner reads back, so rows only move down; still: nothing moves.
  direction: 'up' | 'down' | 'still'
}) => frames.slice(1).flatMap((
  after,
  index,
) => {
  const before = frames[index]!
  const moved = shifts({
    before,
    after,
  })

  if (!moved.length) {
    return []
  }

  const least = Math.min(...moved)
  const most = Math.max(...moved)
  const apart = most - least > 1
  const backwards = direction === 'up' ? least < -1 : direction === 'down' ? most > 1 : Math.max(
    Math.abs(least),
    Math.abs(most),
  ) > 1

  return apart || backwards ? [`frame ${after.index}: rows moved ${least}..${most} scrolling ${direction}`] : []
})

// Frames where the page moved the scroll position against the owner's scroll, other than to keep the rows on screen
// in place as an older page arrives above them.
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
  const before = frames[index]!
  const moved = after.top - before.top
  const back = direction === 'up' ? moved > 0 : moved < 0

  return back && after.loaded === before.loaded ? [`frame ${after.index}: scrolled ${moved}px scrolling ${direction}`] : []
})

// Rows on screen the browser left unpainted.
export const blanks = ({ frames }: { frames: ChatFrame[] }) => frames.flatMap(frame => frame.rows
  .filter(([
    , , painted,
  ]) => !painted)
  .map(([id]) => `frame ${frame.index}: ${id}`))

export const offEnd = ({ frames }: { frames: ChatFrame[] }) => frames
  .filter(frame => frame.fromBottom > 1)
  .map(frame => `frame ${frame.index}: ${frame.fromBottom}px from the end`)
