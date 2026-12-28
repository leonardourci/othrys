import type { TokenizerExtension, Tokens } from 'marked'
import { noteId } from '#chat/note-reference.ts'

function noteLine({
  line,
  tokens,
}: {
  line: string
  tokens: Tokens.Generic[]
}): Tokens.Link | undefined {
  if (!/^ {0,3}\[/.test(line) || tokens.length !== 1) {
    return
  }

  const token = tokens[0]

  return token?.type === 'link' && noteId({ href: String(token.href) }) !== undefined
    ? token as Tokens.Link : undefined
}

export const noteBlocks: TokenizerExtension = {
  name: 'note-reference',
  level: 'block',
  // eslint-disable-next-line othrys/object-params -- Marked owns this callback signature.
  start(src) {
    if (!src.includes('othrys-note:')) {
      return
    }

    let offset = 0

    for (const line of src.split('\n')) {
      if (line.includes('othrys-note:') && noteLine({
        line,
        tokens: this.lexer.inlineTokens(line.trim()),
      })) {
        return offset
      }

      offset += line.length + 1
    }
  },
  // eslint-disable-next-line othrys/object-params -- Marked owns this callback signature.
  tokenizer(src) {
    const raw = /^[^\n]*(?:\n|$)/.exec(src)?.[0]

    if (!raw || !raw.includes('othrys-note:')) {
      return
    }

    const token = noteLine({
      line: raw,
      tokens: this.lexer.inlineTokens(raw.trim()),
    })

    if (token) {
      return {
        type: 'note-reference',
        raw,
        text: token.text,
        href: token.href,
        tokens: token.tokens,
      }
    }
  },
}
