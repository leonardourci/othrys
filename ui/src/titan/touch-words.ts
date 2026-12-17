// The words of one piece of text with their boxes, read once. Steps and drags walk this list and never touch layout.
type Box = {
  left: number
  right: number
  top: number
  bottom: number
}

export type Word = {
  node: Text
  start: number
  end: number
  // Where the word begins in the piece's text, so a selection survives a re-read of the same text.
  at: number
  box: Box
}

const SEGMENTER = new Intl.Segmenter(
  undefined,
  { granularity: 'word' },
)

export const wordSpans = ({ text }: { text: string }) =>
  [...SEGMENTER.segment(text)]
    .filter(part => part.isWordLike)
    .map(part => ({
      start: part.index,
      end: part.index + part.segment.length,
    }))

function textNodes({
  scope,
  within,
  skip,
}: {
  scope: Element
  within: string
  skip: string
}) {
  const found = new Set<Text>()

  for (const root of within ? scope.querySelectorAll(within) : [scope]) {
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
    )

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text && node.data.trim() && !node.parentElement?.closest(skip)) {
        found.add(node)
      }
    }
  }

  return [...found]
}

// One pass over the piece's text: every word's box, relative to `origin` so later scrolling cannot make it stale.
export function readWords({
  scope,
  within,
  skip,
  origin,
}: {
  scope: Element
  within: string
  skip: string
  origin: DOMRect
}) {
  const range = document.createRange()
  const words: Word[] = []
  let offset = 0

  for (const node of textNodes({
    scope,
    within,
    skip,
  })) {
    for (const span of wordSpans({ text: node.data })) {
      range.setStart(
        node,
        span.start,
      )
      range.setEnd(
        node,
        span.end,
      )
      const box = range.getBoundingClientRect()
      words.push({
        node,
        start: span.start,
        end: span.end,
        at: offset + span.start,
        box: {
          left: box.left - origin.left,
          right: box.right - origin.left,
          top: box.top - origin.top,
          bottom: box.bottom - origin.top,
        },
      })
    }

    offset += node.data.length
  }

  return words
}

const gap = ({
  low,
  high,
  at,
}: {
  low: number
  high: number
  at: number
}) => at < low ? low - at : at > high ? at - high : 0

// The word closest to a point, lines first. With `within`, a point farther than that from every word finds none.
export function nearestWord({
  words,
  x,
  y,
  within,
}: {
  words: Word[]
  x: number
  y: number
  within?: number
}) {
  let best = -1
  let bestScore = Infinity

  words.forEach((
    word,
    index,
  ) => {
    const down = gap({
      low: word.box.top,
      high: word.box.bottom,
      at: y,
    })
    const across = gap({
      low: word.box.left,
      high: word.box.right,
      at: x,
    })
    const score = down * 1000 + across

    if (score < bestScore && (within === undefined || (down <= within && across <= within))) {
      best = index
      bestScore = score
    }
  })

  return best
}

// The shaded boxes for words a to b: one per line, each running from its first word to its last.
export function lineBoxes({
  words,
  a,
  b,
}: {
  words: Word[]
  a: number
  b: number
}) {
  const lines: Box[] = []

  for (const word of words.slice(
    a,
    b + 1,
  )) {
    const line = lines.at(-1)

    if (line && Math.abs(line.top - word.box.top) < (word.box.bottom - word.box.top) / 2) {
      line.left = Math.min(
        line.left,
        word.box.left,
      )
      line.right = Math.max(
        line.right,
        word.box.right,
      )
    } else {
      lines.push({ ...word.box })
    }
  }

  return lines
}

export function wordsRange({
  words,
  a,
  b,
}: {
  words: Word[]
  a: number
  b: number
}) {
  const first = words[a]!
  const last = words[b]!
  const range = document.createRange()
  range.setStart(
    first.node,
    first.start,
  )
  range.setEnd(
    last.node,
    last.end,
  )

  return range
}

// The same selection in a fresh read of the same text, or null when the text changed under it.
export function relocate({
  before,
  after,
  a,
  b,
}: {
  before: Word[]
  after: Word[]
  a: number
  b: number
}) {
  const from = after.findIndex(word => word.at === before[a]?.at)
  const to = after.findIndex(word => word.at === before[b]?.at)

  return from < 0 || to < from ? null : {
    a: from,
    b: to,
  }
}
