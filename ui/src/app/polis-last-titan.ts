import { useEffect } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'

// The Titan last opened in each polis, kept in this browser like the nav's hidden flag.
const LAST_TITAN_KEY = 'othrys:polis-last-titan'

function remembered(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAST_TITAN_KEY) ?? '{}')

    return saved && typeof saved === 'object' ? saved as Record<string, string> : {}
  } catch {
    return {}
  }
}

export function useRememberLastTitan({
  polis,
  titan,
}: {
  polis?: string
  titan?: string
}) {
  useEffect(
    () => {
      if (!polis || !titan) {
        return
      }

      try {
        localStorage.setItem(
          LAST_TITAN_KEY,
          JSON.stringify({
            ...remembered(),
            [polis]: titan,
          }),
        )
      } catch { /* Blocked storage only means a polis opens its first Titan. */ }
    },
    [
      polis,
      titan,
    ],
  )
}

// The Titan a click on a polis opens: the one last opened there while it is still in the polis, else its first.
export const lastTitanIn = ({
  polis,
  titans,
}: {
  polis: string
  titans: TitanSummary[]
}) => {
  const last = remembered()[polis]

  return titans.find(titan => titan.id === last) ?? titans[0]
}
