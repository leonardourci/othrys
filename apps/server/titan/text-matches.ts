import { foldCharacter, type Range } from './suggestion-matches.ts'

const LETTER = String.raw`[\p{L}\p{N}]`
const BETWEEN_LETTERS = String.raw`[^\p{L}\p{N}]*`
const IS_LETTER = new RegExp(
  LETTER,
  'u',
)
// As long as the text, so a place in one is the same place in the other.
export const foldText = ({ text }: { text: string }) => text.replace(
  /[A-Z]|[^\p{ASCII}]/gu,
  character => {
    const base = foldCharacter({ character }).replace(
      /\p{M}/gu,
      '',
    )

    return base.length === character.length ? base : character
  },
)

export interface TextWord {
  typed: string
  folded: string
  // The word as whole words written apart: "joaosilva" is "João Silva".
  apart: RegExp
}

export const textWords = ({ query }: { query: string }): TextWord[] => query.normalize('NFC').split(/\s+/u)
  .filter(typed => IS_LETTER.test(typed))
  .map(typed => {
    const folded = foldText({ text: typed })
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

export function placeInText({
  folded,
  word,
}: {
  folded: string
  word: TextWord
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
