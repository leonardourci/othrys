import type { ReactNode } from 'react'
import type { Range } from '#titan/suggestion-matches.ts'

export function MatchedText({
  text,
  ranges,
}: {
  text: string
  ranges: Range[]
}) {
  if (!ranges.length) {
    return text
  }

  const parts: ReactNode[] = []
  let cursor = 0

  for (const {
    from,
    to,
  } of ranges) {
    parts.push(
      text.slice(
        cursor,
        from,
      ),
      <mark key={from}>{text.slice(
        from,
        to,
      )}
      </mark>,
    )
    cursor = to
  }

  parts.push(text.slice(cursor))

  return parts
}
