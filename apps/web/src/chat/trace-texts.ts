import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'

export type ReadTraceTexts = ({ ids }: { ids: string[] }) => Promise<Record<string, string>>

const TEXTS_OF_OPEN_TRACES = new Map<string, Record<string, string>>()

export const TraceTexts = createContext<ReadTraceTexts | undefined>(undefined)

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

export function useTraceTexts({
  ids,
  open,
}: {
  ids?: string[]
  open: boolean
}): {
  texts?: Record<string, string>
  error?: string
} {
  const read = useContext(TraceTexts)
  const key = ids === undefined ? undefined : JSON.stringify(ids)
  const [
    loaded,
    setLoaded,
  ] = useState<{
    key?: string
    read?: ReadTraceTexts
    texts?: Record<string, string>
    error?: string
  }>(() => ({
    key,
    read,
    texts: key === undefined ? undefined : TEXTS_OF_OPEN_TRACES.get(key),
  }))
  const result = loaded.key === key && loaded.read === read ? loaded : undefined

  useEffect(
    () => {
      if (!open && key !== undefined) {
        TEXTS_OF_OPEN_TRACES.delete(key)
      }

      if (!open || key === undefined || !read || result?.texts) {
        return
      }

      let current = true

      const load = async () => {
        try {
          const texts = await read({ ids: JSON.parse(key) as string[] })

          if (current) {
            TEXTS_OF_OPEN_TRACES.set(
              key,
              texts,
            )
            setLoaded({
              key,
              read,
              texts,
            })
          }
        } catch (error) {
          if (current) {
            setLoaded({
              key,
              read,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }
      }

      load()

      return () => {
        current = false
      }
    },
    [
      open,
      read,
      key,
      result?.texts,
    ],
  )

  return result ?? {}
}
