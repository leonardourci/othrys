import { stepsFrom, type Step } from '#drawings/steps.ts'
import { noteId, noteMetadata, type NoteSource } from './note-reference.ts'

export const COMMENTS_HEADING = '## Comments on your reply from '
export const COMMENT_HEADING = '### Comment '
const DRAWING_HEADING = '## Comments on your drawing '
// KEEP: The title and the places come from a page an agent wrote, so both stand as JSON strings and cannot end their line.
const DRAWING_LINE = /^## Comments on your drawing ("(?:[^"\\]|\\.)*"), version (\d+)$/
const PLACE_LINE = /^- (\d+): ("(?:[^"\\]|\\.)*")$/
const STEPS_START = 'After pressing or filling in '
const STEPS_END = ':'
export const MESSAGE_REFERENCE = 'Message reference: '
export const MESSAGE_SECTION = '## Message\n'
const COMMENT_LINE = new RegExp(`^${COMMENT_HEADING}\\d+$`)
const COMMENT_PREVIEW = 48
const ESCAPED_LINE = /^(\s*)\\([>#])/

export interface SentPlace {
  name?: string
  title: string
  version: number
  selector?: string
  steps?: Step[]
}

export interface SentComment {
  id?: string
  source?: NoteSource
  text: string
  quote: string
  words: string
  drawing?: SentPlace
}

export function drawingSection({
  title,
  version,
  places,
}: {
  title: string
  version: number
  places: {
    selector: string
    inside?: string
    steps?: Step[]
  }[]
}): string {
  const lines = ['Places in the page:']
  let stepsAbove = '[]'

  for (const [
    index,
    {
      selector,
      inside,
      steps = [],
    },
  ] of places.entries()) {
    const stepsHere = JSON.stringify(steps)

    if (stepsHere !== stepsAbove) {
      lines.push(`${STEPS_START}${stepsHere}${STEPS_END}`)
      stepsAbove = stepsHere
    }

    lines.push(`- ${index + 1}: ${JSON.stringify(selector)}`)

    if (inside) {
      lines.push(`  In ${JSON.stringify(inside)}`)
    }
  }

  return [
    `${DRAWING_HEADING}${JSON.stringify(title)}, version ${version}`,
    lines.join('\n'),
  ].join('\n\n')
}

function stepsIn({ line }: { line: string }): Step[] | undefined {
  if (!line.startsWith(STEPS_START) || !line.endsWith(STEPS_END)) {
    return
  }

  try {
    return stepsFrom({
      value: JSON.parse(line.slice(
        STEPS_START.length,
        -STEPS_END.length,
      )),
    })
  } catch (error) {
    if (error instanceof SyntaxError) {
      return
    }

    throw error
  }
}

export const commentsOnDrawing = ({ text }: { text: string }) =>
  text.split('\n').some(line => DRAWING_LINE.test(line))

const oneLine = ({ lines }: { lines: string[] }) => lines.join(' ')
  .replace(
    /\s+/g,
    ' ',
  )
  .trim()

function quoteWithoutParagraph({ lines }: { lines: string[] }): string {
  const quoted = lines.filter(line => line.startsWith('>')).map(line => line.replace(
    /^> ?/,
    '',
  ))
  const paragraphAt = quoted.findIndex((
    line,
    index,
  ) => !line && quoted[index + 1]?.startsWith('>'))

  return oneLine({
    lines: paragraphAt < 0 ? quoted : quoted.slice(
      0,
      paragraphAt,
    ),
  })
}

const wordsOf = ({ lines }: { lines: string[] }) => oneLine({
  lines: lines.filter(line => !line.startsWith('>')).map(line => line.replace(
    ESCAPED_LINE,
    '$1$2',
  )),
})

function sentSections({ text }: { text: string }): {
  lines: string[]
  drawing?: SentPlace
  id?: string
  source?: NoteSource
}[] {
  const comments: {
    lines: string[]
    drawing?: SentPlace
    id?: string
    source?: NoteSource
  }[] = []
  let comment: typeof comments[number] | undefined
  let drawing: SentPlace | undefined
  let places = new Map<string, Pick<SentPlace, 'selector' | 'steps'>>()
  let steps: Step[] = []
  let readyLink = false
  let source: Omit<NoteSource, 'block' | 'offset'> | undefined

  for (const line of text.split('\n')) {
    const [
      , title,
      version,
    ] = DRAWING_LINE.exec(line) ?? []

    if (title !== undefined || line.startsWith(COMMENTS_HEADING)) {
      comment = undefined
      source = undefined

      if (title === undefined) {
        const message = line.slice(COMMENTS_HEADING.length)
        source = { messageId: message }

        if (/^\d{4}-\d{2}-\d{2}T/.test(message)) {
          source.at = message
        }
      }

      places = new Map()
      steps = []
      drawing = title === undefined ? undefined : {
        title: JSON.parse(title) as string,
        version: Number(version),
      }
    } else if (COMMENT_LINE.test(line)) {
      comment = {
        lines: [],
        drawing: drawing && {
          ...drawing,
          ...places.get(line.slice(COMMENT_HEADING.length)),
        },
      }
      comments.push(comment)
      readyLink = false
    } else if (comment) {
      const metadata = comment.lines.length === 0 ? noteMetadata({ line }) : undefined

      if (metadata) {
        comment.id = metadata.id
        comment.source = metadata.source

        if (!comment.source && source && metadata.block !== undefined
          && metadata.offset !== undefined) {
          comment.source = {
            ...source,
            block: metadata.block,
            offset: metadata.offset,
          }
        }

        if (comment.drawing && metadata.name !== undefined) {
          comment.drawing.name = metadata.name
        }

        readyLink = true
        continue
      }

      if (readyLink) {
        readyLink = false
        const ready = /^\[[^\n]+\]\((othrys-note:[^)]*)\)$/.exec(line)

        if (ready && noteId({ href: ready[1]! }) === comment.id) {
          continue
        }
      }

      comment.lines.push(line)
    } else {
      if (source && line.startsWith(MESSAGE_REFERENCE)) {
        source.reference = line.slice(MESSAGE_REFERENCE.length)
      }

      steps = stepsIn({ line }) ?? steps
      const [
        , number,
        selector,
      ] = PLACE_LINE.exec(line) ?? []

      if (number && selector) {
        places.set(
          number,
          {
            selector: JSON.parse(selector) as string,
            steps,
          },
        )
      }
    }
  }

  return comments
}

export function sentComments({ text }: { text: string }): {
  comments: [SentComment, ...SentComment[]]
  message: string
} | undefined {
  if (!text.startsWith(COMMENTS_HEADING) && !text.startsWith(DRAWING_HEADING)) {
    return undefined
  }

  const messageAt = text.indexOf(`\n\n${MESSAGE_SECTION}`)
  const [
    first,
    ...others
  ] = sentSections({
    text: messageAt < 0 ? text : text.slice(
      0,
      messageAt,
    ),
  }).map(({
    lines,
    drawing,
    id,
    source,
  }) => ({
    drawing,
    id,
    source,
    text: lines.join('\n').trim(),
    quote: quoteWithoutParagraph({ lines }),
    words: wordsOf({ lines }),
  }))

  if (!first) {
    return undefined
  }

  return {
    comments: [
      first,
      ...others,
    ],
    message: messageAt < 0 ? '' : text.slice(messageAt + `\n\n${MESSAGE_SECTION}`.length).trim(),
  }
}

export const cutComment = ({ text }: { text: string }) => {
  if (text.length <= COMMENT_PREVIEW) {
    return text
  }

  const words = text.slice(
    0,
    COMMENT_PREVIEW + 1,
  ).replace(
    /\s+\S*$/,
    '',
  )

  return `${words}…`
}
