import { MESSAGE_DECORATIONS, messageBlockKey } from './message-selection.ts'
import { quoteStart, type ChatComment } from './chat.ts'

const COMMENT_HIGHLIGHT = 'othrys-comments'
const COMMENT_EMPHASIS = 'othrys-comment-emphasis'
const paintedRanges = new Map<string, {
  key: string
  highlight: Highlight
  ranges: Range[]
}>()

// The block's own text: links included, its comment cards and the pill left out.
function* blockText({ block }: { block: Element }) {
  const walker = document.createTreeWalker(
    block,
    NodeFilter.SHOW_TEXT,
  )

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && !node.parentElement?.closest(MESSAGE_DECORATIONS)) {
      yield node
    }
  }
}

type Point = {
  node: Text
  offset: number
  position: number
}

function quoteRange({
  block,
  comment,
}: {
  block: Element
  comment: ChatComment
}) {
  let text = ''
  const points: Point[] = []
  let position = 0

  for (const node of blockText({ block })) {
    for (let offset = 0; offset < node.length; offset++, position++) {
      const space = /\s/.test(node.data[offset]!)

      if (!space || text && !text.endsWith(' ')) {
        text += space ? ' ' : node.data[offset]
        points.push({
          node,
          offset,
          position,
        })
      }
    }
  }

  const wanted = comment.quote.replace(
    /\s+/g,
    ' ',
  ).trim()
  const found = quoteStart({
    text,
    quote: wanted,
    start: comment.start,
    positions: points.map(point => point.position),
  })

  // A whole-block comment quotes the block's Markdown source, so it marks all of the block.
  const whole = found < 0 && comment.quote === comment.paragraph && points.length > 0
  const at = whole ? 0 : found
  const length = whole ? points.length : wanted.length

  if (at < 0) {
    return null
  }

  const start = points[at]!, end = points[at + length - 1]!
  const range = document.createRange()
  range.setStart(
    start.node,
    start.offset,
  )
  range.setEnd(
    end.node,
    end.offset + 1,
  )

  return range
}

export const HIGHLIGHT_SUPPORTED = typeof CSS !== 'undefined' && 'highlights' in CSS

const pointAt = ({
  block,
  position,
}: {
  block: Element
  position: number
}) => {
  let remaining = position
  const texts = [...blockText({ block })]

  for (const node of texts) {
    if (remaining <= node.length) {
      return {
        node,
        offset: remaining,
      }
    }

    remaining -= node.length
  }

  const node = texts.at(-1)

  return node ? {
    node,
    offset: node.length,
  } : null
}

export function commentRange({
  host,
  comment,
}: {
  host: HTMLElement
  comment: ChatComment
}) {
  const block = host.querySelector(`[data-message-block="${CSS.escape(messageBlockKey(comment))}"]`)

  if (!block) {
    return null
  }

  if (!comment.end) {
    return quoteRange({
      block,
      comment,
    })
  }

  const endBlock = host.querySelector(`[data-message-block="${CSS.escape(messageBlockKey({
    messageId: comment.messageId,
    offset: comment.end.offset,
  }))}"]`)

  if (!endBlock) {
    return null
  }

  const start = pointAt({
    block,
    position: comment.start ?? 0,
  })
  const end = pointAt({
    block: endBlock,
    position: comment.end.position,
  })

  if (!start || !end) {
    return null
  }

  const range = document.createRange()
  range.setStart(
    start.node,
    start.offset,
  )
  range.setEnd(
    end.node,
    end.offset,
  )

  return range
}

export function commentRanges({
  host,
  comment,
}: {
  host: HTMLElement
  comment: ChatComment
}) {
  const selection = commentRange({
    host,
    comment,
  })
  const message = selection?.startContainer.parentElement?.closest('.message')

  if (!selection || !message) {
    return []
  }

  return [...blockText({ block: message })].flatMap(node => {
    if (!selection.intersectsNode(node)) {
      return []
    }

    const start = selection.startContainer === node ? selection.startOffset : 0
    const end = selection.endContainer === node ? selection.endOffset : node.length

    if (start >= end) {
      return []
    }

    const range = document.createRange()
    range.setStart(
      node,
      start,
    )
    range.setEnd(
      node,
      end,
    )

    return [range]
  })
}

export function clearHighlights({ name }: { name: string }) {
  if (!HIGHLIGHT_SUPPORTED) {
    return
  }

  paintCommentRanges({
    name,
    ranges: [],
  })
  paintCommentRanges({
    name: commentEmphasisName({ name }),
    ranges: [],
  })
}

export const commentEmphasisName = ({ name }: { name: string }) => `${name}-emphasis`

export function paintCommentRanges({
  name,
  ranges,
  priority = 0,
}: {
  name: string
  ranges: Range[]
  priority?: number
}) {
  const previous = paintedRanges.get(name)

  if (previous) {
    for (const range of previous.ranges) {
      previous.highlight.delete(range)
    }

    if (!previous.highlight.size) {
      CSS.highlights.delete(previous.key)
    }

    paintedRanges.delete(name)
  }

  if (!ranges.length) {
    return
  }

  const key = priority ? COMMENT_EMPHASIS : COMMENT_HIGHLIGHT
  const highlight = CSS.highlights.get(key) ?? new Highlight()
  highlight.priority = priority

  for (const range of ranges) {
    highlight.add(range)
  }

  CSS.highlights.set(
    key,
    highlight,
  )
  paintedRanges.set(
    name,
    {
      key,
      highlight,
      ranges,
    },
  )
}
