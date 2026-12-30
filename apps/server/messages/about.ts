import { TitanError } from '#store/errors.ts'

const UPDATE = 'update'

export const MARKS = {
  decision: 'Decision',
  learning: 'Learned',
  next: 'Left to do',
} as const

export type MarkedKind = keyof typeof MARKS

// KEEP: Every reader of a transcript leaves an othrys-context block out, so the line never shows as the owner's words.
export const askToRecord = ({ text }: { text: string }) =>
  `${text}\n\n<othrys-context>If this decides or changes something, record it in your next report with --about decision.</othrys-context>`

const KINDS = [
  ...Object.keys(MARKS),
  UPDATE,
]

const aboutHelp = `--about takes ${KINDS.join(', ')}, such as --about decision "The owner said: keep the old file"`

export function markedKinds({ about }: { about?: string }): string[] {
  const kinds = about?.split(',').map(kind => kind.trim()) ?? []
  const unknown = kinds.find(kind => !Object.hasOwn(
    MARKS,
    kind,
  ))

  if (unknown !== undefined) {
    throw new TitanError({
      message: `unknown kind "${unknown}"`,
      code: 'VALIDATION_ERROR',
      help: [`--about takes one or more of ${Object.keys(MARKS).join(',')}`],
    })
  }

  return kinds
}

export function requireAbout({ about }: { about?: string }) {
  if (about === undefined) {
    throw new TitanError({
      message: 'say what this is about',
      code: 'VALIDATION_ERROR',
      help: [aboutHelp],
    })
  }
}

export function markedText({
  about,
  text,
}: {
  about?: string
  text: string
}): string {
  if (about === undefined || about === UPDATE) {
    return text
  }

  const word = Object.hasOwn(
    MARKS,
    about,
  ) ? MARKS[about as MarkedKind] : undefined

  if (!word) {
    throw new TitanError({
      message: `unknown kind "${about}"`,
      code: 'VALIDATION_ERROR',
      help: [aboutHelp],
    })
  }

  const mark = `${word}:`

  return text.startsWith(mark) ? text : `${mark} ${text}`
}
