import { useEffect } from 'react'
import type { DeslopOverview } from '#deslop/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'

const OVERVIEW = 'deslop-overview'

export function useDeslopOverview({
  command,
  notify,
  connected,
}: {
  command: Command
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const {
    value,
    error,
  } = useCachedList<DeslopOverview>({
    key: OVERVIEW,
    connected,
    open: true,
    fetch: async () => await command({
      name: 'deslop',
      args: [],
    }) as unknown as DeslopOverview,
  })
  useEffect(
    () => {
      if (error) {
        notify({ text: error })
      }
    },
    [error],
  )

  const change = async ({
    from = command,
    args,
  }: {
    from?: Command
    args: string[]
  }) => {
    try {
      receiveValue({
        key: OVERVIEW,
        value: await from({
          name: 'deslop',
          args: [
            ...args,
            '--event-id',
            crypto.randomUUID(),
          ],
        }),
      })

      return true
    } catch (failure) {
      notify({ text: (failure as Error).message })

      return false
    }
  }

  return {
    overview: value,
    change,
  }
}
