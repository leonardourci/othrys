import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { filterRows, foldCharacter, prepareRow, type Range } from '#titan/suggestion-matches.ts'
import { HEADER } from './files.ts'

const EXCERPT_LENGTH = 110
const EXCERPT_BEFORE = 24
const GAP = '…'
const LETTER = String.raw`[\p{L}\p{N}]`
const BETWEEN_LETTERS = String.raw`[^\p{L}\p{N}]*`
const IS_LETTER = new RegExp(
  LETTER,
  'u',
)
const TAGS = /<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1>|<[^>]+>/gi
const LINK_ADDRESS = /\]\([^)\s]*\)/g
const MARKUP = /[*`#|>[\]\s]+/g
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

interface Excerpt {
  text: string
  ranges: Range[]
}

export interface Found {
  titleRanges: Range[]
  excerpt?: Excerpt
}

interface Searched {
  file: string
  key: string
  title: string
  titanName?: string
  project?: string
  date: string
}

interface DocumentText {
  key: string
  plain: string
  // As long as plain, so a place in one is the same place in the other.
  folded: string
}

const knownTexts = new Map<string, DocumentText>()

const plainText = ({
  text,
  isPage,
}: {
  text: string
  isPage: boolean
}) => {
  const words = isPage ? text.replace(
    TAGS,
    ' ',
  ).replace(
    /&(?:amp|lt|gt|quot|#39|nbsp);/g,
    entity => ENTITIES[entity]!,
  ) : text.replace(
    HEADER,
    '',
  )

  return words.replace(
    LINK_ADDRESS,
    '',
  ).replace(
    MARKUP,
    ' ',
  )
    .trim()
    .normalize('NFC')
}

const foldKeepingLength = ({ text }: { text: string }) => text.replace(
  /[A-Z]|[^\p{ASCII}]/gu,
  character => {
    const base = foldCharacter({ character }).replace(
      /\p{M}/gu,
      '',
    )

    return base.length === character.length ? base : character
  },
)

function textOf({
  file,
  key,
}: Pick<Searched, 'file' | 'key'>): DocumentText {
  const known = knownTexts.get(file)

  if (known?.key === key) {
    return known
  }

  const plain = plainText({
    text: readFileSync(
      join(
        othrysHome(),
        file,
      ),
      'utf8',
    ),
    isPage: extname(file) === '.html',
  })
  const text = {
    key,
    plain,
    folded: foldKeepingLength({ text: plain }),
  }
  knownTexts.set(
    file,
    text,
  )

  return text
}

interface Word {
  typed: string
  folded: string
  // The word as whole words written apart: "joaosilva" is "João Silva".
  apart: RegExp
}

const wordsOf = ({ query }: { query: string }): Word[] => query.normalize('NFC').split(/\s+/u)
  .filter(typed => IS_LETTER.test(typed))
  .map(typed => {
    const folded = foldKeepingLength({ text: typed })
    const letters = [...folded].filter(character => IS_LETTER.test(character))

    return {
      typed,
      folded,
      apart: new RegExp(
        `(?<!${LETTER})${letters.join(BETWEEN_LETTERS)}(?!${LETTER})`,
        'u',
      ),
    }
  })

function placeInText({
  text: { folded },
  word,
}: {
  text: DocumentText
  word: Word
}): Range | undefined {
  const first = folded.indexOf(word.folded)

  if (first === -1) {
    const apart = word.apart.exec(folded)

    return apart ? {
      from: apart.index,
      to: apart.index + apart[0].length,
    } : undefined
  }

  let from = first

  while (from > 0 && IS_LETTER.test(folded[from - 1]!)) {
    const next = folded.indexOf(
      word.folded,
      from + 1,
    )

    if (next === -1) {
      from = first
      break
    }

    from = next
  }

  return {
    from,
    to: from + word.folded.length,
  }
}

const wordStart = ({
  plain,
  place,
}: {
  plain: string
  place: Range
}) => {
  const early = Math.max(
    0,
    place.from - EXCERPT_BEFORE,
  )
  const space = plain.indexOf(
    ' ',
    early,
  )

  return early > 0 && space !== -1 && space < place.from ? space + 1 : early
}

function wordEnd({
  plain,
  least,
  most,
}: {
  plain: string
  least: number
  most: number
}) {
  if (most >= plain.length) {
    return plain.length
  }

  return Math.max(
    least,
    plain.lastIndexOf(
      ' ',
      most,
    ),
  )
}

function excerptOf({
  plain,
  places,
}: {
  plain: string
  places: Range[]
}): Excerpt {
  const length = Math.floor(EXCERPT_LENGTH / places.length)
  const pieces: (Range & { marks: Range[] })[] = []

  for (const place of places.toSorted((
    a,
    b,
  ) => a.from - b.from)) {
    const last = pieces.at(-1)
    const from = wordStart({
      plain,
      place,
    })
    const to = wordEnd({
      plain,
      least: place.to,
      most: from + length,
    })

    if (last && from <= last.to) {
      last.to = wordEnd({
        plain,
        least: place.to,
        most: last.to + length,
      })
      last.marks.push(place)
    } else {
      pieces.push({
        from,
        to,
        marks: [place],
      })
    }
  }

  let text = ''
  const ranges: Range[] = []

  for (const {
    from,
    to,
    marks,
  } of pieces) {
    text += from > 0 ? GAP : ''
    const shift = text.length - from
    ranges.push(...marks.map(mark => ({
      from: mark.from + shift,
      to: mark.to + shift,
    })))
    text += plain.slice(
      from,
      to,
    )
  }

  return {
    text: pieces.at(-1)!.to < plain.length ? `${text}${GAP}` : text,
    ranges,
  }
}

const rangesIn = ({
  title,
  query,
}: {
  title: string
  query: string
}) => filterRows({
  rows: [prepareRow({ item: { title } })],
  query,
})[0]?.ranges

function findBeyondTitle({
  document,
  words,
}: {
  document: Searched
  words: Word[]
}): Found | undefined {
  const facts = [
    document.titanName,
    document.project,
    document.date,
  ].filter(Boolean).join(' · ')
  const titleRanges: Range[] = []
  const places: Range[] = []

  for (const word of words) {
    const inTitle = rangesIn({
      title: document.title,
      query: word.typed,
    })

    if (inTitle) {
      titleRanges.push(...inTitle)
      continue
    }

    if (rangesIn({
      title: facts,
      query: word.typed,
    })) {
      continue
    }

    const place = placeInText({
      text: textOf(document),
      word,
    })

    if (!place) {
      return undefined
    }

    places.push(place)
  }

  return {
    titleRanges,
    excerpt: places.length ? excerptOf({
      plain: textOf(document).plain,
      places,
    }) : undefined,
  }
}

export function* searchSteps<Document extends Searched>({
  documents,
  query,
}: {
  documents: Document[]
  query: string
}): Generator<void, (Document & Partial<Found>)[]> {
  const words = wordsOf({ query })

  if (!words.length) {
    return documents
  }

  const byTitle = filterRows({
    rows: documents.map(item => prepareRow({ item })),
    query,
  }).map(({
    row: { item },
    ranges,
  }) => ({
    ...item,
    titleRanges: ranges,
  }))
  const titled = new Set(byTitle.map(({ file }) => file))
  const beyond: (Document & Found)[] = []

  for (const document of documents) {
    if (!titled.has(document.file)) {
      const found = findBeyondTitle({
        document,
        words,
      })

      if (found) {
        beyond.push({
          ...document,
          ...found,
        })
      }

      yield
    }
  }

  return [
    ...byTitle,
    ...beyond,
  ]
}
