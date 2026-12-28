import { marked } from 'marked'
import type { SentPlace } from './comment-message.ts'

export interface NoteSource {
  messageId: string
  reference?: string
  at?: string
  block: number
  offset: number
}

export interface NoteMetadata {
  id: string
  name?: string
  block?: number
  offset?: number
  source?: NoteSource
}

export interface SavedNote {
  id: string
  quote: string
  words: string
  drawing?: SentPlace
  source?: NoteSource
}

export const NOTE_METADATA = 'Note reference: '
export const NOTE_REPLY_HINT = 'Put each answer below its note link.'

export function noteId({ href }: { href: string }): string | undefined {
  if (!href.startsWith('othrys-note:')) {
    return
  }

  try {
    return decodeURIComponent(href.slice('othrys-note:'.length)) || undefined
  } catch (error) {
    if (!(error instanceof URIError)) {
      throw error
    }
  }
}

export const noteLabel = ({ quote }: { quote: string }) =>
  `Your note on “${quote.replace(
    /\s+/g,
    ' ',
  ).trim()}”`

export const noteLink = ({
  id,
  quote,
}: {
  id: string
  quote: string
}) =>
  `[${noteLabel({ quote }).replace(
    /[\\[\]]/g,
    '\\$&',
  )}](othrys-note:${encodeURIComponent(id)})`

export function noteIds({ text }: { text: string }): string[] {
  if (!text.includes('othrys-note:')) {
    return []
  }

  const ids = new Set<string>()
  marked.walkTokens(
    marked.lexer(text),
    // eslint-disable-next-line othrys/object-params -- Marked owns this callback signature.
    token => {
      const id = token.type === 'link' ? noteId({ href: token.href }) : undefined

      if (id) {
        ids.add(id)
      }
    },
  )

  return [...ids]
}

export function noteMetadata({ line }: { line: string }): NoteMetadata | undefined {
  if (!line.startsWith(NOTE_METADATA)) {
    return
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(line.slice(NOTE_METADATA.length))
  } catch (error) {
    if (error instanceof SyntaxError) {
      return
    }

    throw error
  }

  if (!parsed || typeof parsed !== 'object') {
    return
  }

  const value = parsed as NoteMetadata
  const source = value.source
  const validSource = source === undefined || source && typeof source === 'object'
    && typeof source.messageId === 'string' && Number.isSafeInteger(source.block) && source.block >= 0
    && Number.isSafeInteger(source.offset) && source.offset >= 0
    && [
      source.reference,
      source.at,
    ].every(text => text === undefined || typeof text === 'string')

  const validPosition = [
    value.block,
    value.offset,
  ].every(position => position === undefined || Number.isSafeInteger(position) && position >= 0)

  if (typeof value.id === 'string' && value.id && validSource && validPosition
    && (value.name === undefined || typeof value.name === 'string')) {
    return {
      id: value.id,
      name: value.name,
      block: value.block,
      offset: value.offset,
      source,
    }
  }
}
