import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'

// Reads the full text of collapsed tool rows from the conversation the server holds for this chat.
export type ReadTraceTexts = ({ ids }: { ids: string[] }) => Promise<Record<string, string>>

export const TraceTexts = createContext<ReadTraceTexts | undefined>(undefined)

// The reader a chat provides: the server answers from the conversation it holds for this tab.
export function useTraceReader({
  card,
  command,
}: {
  card: string
  command: Command
}): ReadTraceTexts {
  return useCallback(
    async ({ ids }) => (await command({
      name: 'thread',
      args: [
        card,
        '--entry',
        ...ids,
      ],
    })).texts as Record<string, string>,
    [
      card,
      command,
    ],
  )
}

// The rows' text once the row is open; it is read once per mounted row.
export function useTraceTexts({
  ids,
  open,
}: {
  ids?: string[]
  open: boolean
}) {
  const read = useContext(TraceTexts)
  const [
    loaded,
    setLoaded,
  ] = useState<{
    texts?: Record<string, string>
    error?: string
  }>({})
  const wanted = open && ids !== undefined && read !== undefined && !loaded.texts && !loaded.error
  const key = ids?.join('\n')

  useEffect(
    () => {
      if (!wanted) {
        return
      }

      let current = true
      read({ ids: key!.split('\n') }).then(
        texts => current && setLoaded({ texts }),
        (error: Error) => current && setLoaded({ error: error.message }),
      )

      return () => {
        current = false
      }
    },
    [
      wanted,
      read,
      key,
    ],
  )

  return loaded
}
