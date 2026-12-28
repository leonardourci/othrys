import type { Page } from 'playwright-core'

interface ChatFrame {
  label: string
  index: number
  top: number
  viewportTop: number
  viewportHeight: number
  fromBottom: number
  scrolls: boolean
  away: boolean
  loaded: number
  composerBottomGap?: number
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
  wheel: {
    frame: number
    ordinal: number
    top: number
    remaining: number
    away: boolean
    deltaY: number
  }[]
  scrollWrites: {
    label: string
    frame: number
    topBeforeWrite: number
    remaining: number
    away: boolean
    ordinal: number
    requested: unknown
    stack?: string
    topAfterWrite?: number
  }[]
}

export function recordChatFrames() {
  const log: ChatLog = {
    frames: [],
    removed: [],
    scrollWrites: [],
    wheel: [],
  }
  let index = 0
  let serial = 0
  const scrollTop = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'scrollTop',
  )
  const scrollTo = Element.prototype.scrollTo

  const noteWrite = ({
    element,
    requested,
  }: {
    element: Element
    requested: unknown
  }) => {
    if (!element.matches('[data-titan-workspace][data-active=true] .chat-messages')) {
      return undefined
    }

    const entry = {
      label: element.getAttribute('aria-label') ?? '',
      frame: index,
      topBeforeWrite: element.scrollTop,
      remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
      away: (element as HTMLElement).dataset.away === 'true',
      ordinal: serial++,
      requested,
      stack: new Error().stack,
      topAfterWrite: undefined as number | undefined,
    }
    log.scrollWrites.push(entry)

    return entry
  }

  document.addEventListener(
    'wheel',
    event => {
      const element = event.target instanceof Element ? event.target.closest('.chat-messages') : null

      if (element) {
        log.wheel.push({
          frame: index,
          ordinal: serial++,
          top: element.scrollTop,
          remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
          away: (element as HTMLElement).dataset.away === 'true',
          deltaY: event.deltaY,
        })
      }
    },
    {
      capture: true,
      passive: true,
    },
  )

  Object.defineProperty(
    Element.prototype,
    'scrollTop',
    {
      ...scrollTop,
      // eslint-disable-next-line othrys/object-params -- the DOM owns the setter's signature.
      set(
        this: Element,
        value: number,
      ) {
        const entry = noteWrite({
          element: this,
          requested: value,
        })
        scrollTop?.set?.call(
          this,
          value,
        )

        if (entry) {
          entry.topAfterWrite = this.scrollTop
        }
      },
    },
  )

  // eslint-disable-next-line othrys/object-params -- the DOM owns scrollTo's signature.
  Element.prototype.scrollTo = function (
    this: Element,
    ...position: unknown[]
  ) {
    const entry = noteWrite({
      element: this,
      requested: position,
    })
    Reflect.apply(
      scrollTo,
      this,
      position,
    )

    if (entry) {
      entry.topAfterWrite = this.scrollTop
    }
  } as typeof scrollTo

  Object.assign(
    window,
    { chatLog: log },
  )
  let changedSinceFrame = false
  // A resize between painting and sampling would measure a layout the browser has yet to paint.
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
        composerBottomGap: composer && innerHeight - composer.bottom,
        label: chat.getAttribute('aria-label') ?? '',
        index,
        top: chat.scrollTop,
        viewportTop: box.top,
        viewportHeight: innerHeight,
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
        scrollWrites: log.scrollWrites
          .filter(write => write.label === chatLabel && write.frame >= sinceFrame),
      }
    },
    {
      chatLabel: label,
      sinceFrame: since,
    },
  )
}

export const resetChatLog = ({ page }: { page: Page }) => page.evaluate(() => {
  const log = (window as unknown as { chatLog: ChatLog }).chatLog
  log.frames.length = 0
  log.removed.length = 0
  log.scrollWrites.length = 0
})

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
  compareToFirst = false,
}: {
  frames: ChatFrame[]
  direction: 'up' | 'down' | 'still'
  edge?: 'top' | 'fromBottom'
  compareToFirst?: boolean
}) => frames.slice(1).flatMap((
  after,
  index,
) => {
  const before = compareToFirst ? frames[0] : frames[index]

  if (!before) {
    return []
  }

  const moved = shifts({
    before,
    after,
    edge,
  })

  if (!moved.length) {
    return compareToFirst ? [`frame ${after.index}: no rows in common with frame ${before.index}`] : []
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

export const composerBottomChanges = ({ frames }: { frames: ChatFrame[] }) => {
  const initialGap = frames[0]?.composerBottomGap

  return frames.flatMap(frame => {
    const gap = frame.composerBottomGap

    if (gap === undefined) {
      return [`frame ${frame.index}: composer missing`]
    }

    if (initialGap === undefined || Math.abs(gap - initialGap) > 1) {
      return [`frame ${frame.index}: composer bottom gap ${gap}px, initially ${initialGap}px`]
    }

    return []
  })
}

export const offEnd = ({ frames }: { frames: ChatFrame[] }) => frames
  .filter(frame => frame.fromBottom > 1)
  .map(frame => `frame ${frame.index}: ${frame.fromBottom}px from the end`)
