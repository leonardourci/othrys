import type { ReactNode } from 'react'
import type { Range } from '#titan/suggestion-matches.ts'

function inOrderAndApart({ ranges }: { ranges: Range[] }): Range[] {
  const joined: Range[] = []

  for (const {
    from,
    to,
  } of ranges.toSorted((
      a,
      b,
    ) => a.from - b.from)) {
    const last = joined.at(-1)

    if (last && from <= last.to) {
      last.to = Math.max(
        last.to,
        to,
      )
    } else {
      joined.push({
        from,
        to,
      })
    }
  }

  return joined
}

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
  } of inOrderAndApart({ ranges })) {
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
