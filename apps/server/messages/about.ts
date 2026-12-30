import { TitanError } from '#store/errors.ts'

const UPDATE = 'update'

export const MARKS = {
  decision: 'Decision',
  learning: 'Learned',
  next: 'Left to do',
} as const

export type MarkedKind = keyof typeof MARKS

const KINDS = [
  ...Object.keys(MARKS),
  UPDATE,
]

const isMarked = ({ about }: { about: string }): about is MarkedKind => Object.hasOwn(
  MARKS,
  about,
)

export const aboutHelp = `--about takes ${KINDS.join(', ')}, such as --about decision "The owner said: keep the old file"`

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

  if (!isMarked({ about })) {
    throw new TitanError({
      message: `unknown kind "${about}"`,
      code: 'VALIDATION_ERROR',
      help: [aboutHelp],
    })
  }

  const mark = `${MARKS[about]}:`

  return text.startsWith(mark) ? text : `${mark} ${text}`
}
