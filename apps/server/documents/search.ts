import { readDrawing, type DrawingPlace } from '#drawings/files.ts'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { filterRows, prepareRow, type Range } from '#chat/suggestion-matches.ts'
import { foldKeepingLength, placeInText, textWords, type TextWord } from '#chat/text-matches.ts'
import { HEADER } from './files.ts'

const EXCERPT_LENGTH = 110
const EXCERPT_BEFORE = 24
const GAP = '…'
const TAGS = /<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1>|<[^>]+>/gi
const TABLE_RULES_AND_IMAGE_SIGNS = /^(?=.*---)[ \t|:-]+$|!(?=\[)/gm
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
  drawing?: Omit<DrawingPlace, 'digest'>
  file: string
  key: string
  title: string
  titanName?: string
  project?: string
  task?: string
  date: string
}

interface DocumentText {
  key: string
  plain: string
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
    TABLE_RULES_AND_IMAGE_SIGNS,
    '',
  ).replace(
    LINK_ADDRESS,
    '',
  )
    .replace(
      MARKUP,
      ' ',
    )
    .trim()
    .normalize('NFC')
}

function textOf({
  file,
  key,
  drawing,
}: Pick<Searched, 'file' | 'key' | 'drawing'>): DocumentText {
  const known = knownTexts.get(file)

  if (known?.key === key) {
    return known
  }

  const source = drawing
    ? readDrawing({
      home: othrysHome(),
      place: {
        ...drawing,
        digest: key,
      },
    })?.toString('utf8') ?? ''
    : readFileSync(
      join(
        othrysHome(),
        file,
      ),
      'utf8',
    )
  const plain = plainText({
    text: source,
    isPage: drawing !== undefined || extname(file) === '.html',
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
  words: TextWord[]
}): Found | undefined {
  const facts = [
    document.titanName,
    document.project,
    document.task,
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
      folded: textOf(document).folded,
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
  const words = textWords({ query })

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
