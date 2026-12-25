import { clip } from '#oracle/text.ts'
import { sentComments } from './comment-message.ts'

const COMMENT_QUOTE_LIMIT = 80

export function ownerWords({ text }: { text: string }): string {
  const sent = sentComments({ text })

  if (!sent) {
    return text
  }

  const comments = sent.comments.map(({
    quote,
    words,
    drawing,
  }) => `on "${clip({
    text: quote,
    size: COMMENT_QUOTE_LIMIT,
  })}"${drawing ? ` in the drawing ${drawing.title}, version ${drawing.version}` : ''}: ${words}`)

  return [
    ...comments,
    sent.message,
  ].filter(Boolean).join('; ')
}
