export const COMMENTS_HEADING = '## Comments on your reply from '
export const COMMENT_HEADING = '### Comment '
export const MESSAGE_SECTION = '## Message\n'
const COMMENT_LINE = new RegExp(`^${COMMENT_HEADING}\\d+$`)
const ESCAPED_LINE = /^(\s*)\\([>#])/

interface SentComment {
  text: string
  quote: string
  words: string
}

const oneLine = ({ lines }: { lines: string[] }) => lines.join(' ')
  .replace(
    /\s+/g,
    ' ',
  )
  .trim()

// A short quote's paragraph follows it as a nested quote after an empty line.
function quoteOf({ lines }: { lines: string[] }): string {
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

function commentLines({ text }: { text: string }): string[][] {
  const comments: string[][] = []
  let comment: string[] | undefined

  for (const line of text.split('\n')) {
    if (line.startsWith(COMMENTS_HEADING)) {
      comment = undefined
    } else if (COMMENT_LINE.test(line)) {
      comment = []
      comments.push(comment)
    } else {
      comment?.push(line)
    }
  }

  return comments
}

export function sentComments({ text }: { text: string }): {
  comments: [SentComment, ...SentComment[]]
  message: string
} | undefined {
  if (!text.startsWith(COMMENTS_HEADING)) {
    return undefined
  }

  const messageAt = text.indexOf(`\n\n${MESSAGE_SECTION}`)
  const [
    first,
    ...others
  ] = commentLines({
    text: messageAt < 0 ? text : text.slice(
      0,
      messageAt,
    ),
  }).map(lines => ({
    text: lines.join('\n').trim(),
    quote: quoteOf({ lines }),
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
