import { useEffect } from 'react'
import { USAGE_MS } from '#usage/reading.ts'
import type { PageAccounts } from '#usage/usage.service.ts'
import type { Command } from '#web-app/connection.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { usePageShown } from '#web-shared/screen.ts'

const ACCOUNTS = 'accounts'

export const receiveAccounts = ({ accounts }: { accounts: PageAccounts }) => receiveValue({
  key: ACCOUNTS,
  value: accounts,
})

export const useAccountReadings = () => useReceivedValue<PageAccounts>({ key: ACCOUNTS })

function dueAt({ accounts }: { accounts: PageAccounts }): number {
  if (!accounts.list.length) {
    return 0
  }

  return Math.min(...accounts.list.map(account => account.dueAt ?? Infinity))
}

// Asks for a new reading once one is due; the answer reaches every window with the page's state.
export function useFreshReadings({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}) {
  const accounts = useAccountReadings()
  const shown = usePageShown()
  const due = accounts ? dueAt({ accounts }) : Infinity

  useEffect(
    () => {
      if (!connected || !shown || due === Infinity) {
        return
      }

      let timer: ReturnType<typeof setTimeout>

      const ask = () => {
        command({
          name: 'usage',
          args: [],
        }).catch((error: Error) => console.error(
          'Account reading failed',
          error,
        ))
        timer = setTimeout(
          ask,
          USAGE_MS,
        )
      }

      timer = setTimeout(
        ask,
        Math.max(
          0,
          due - Date.now(),
        ),
      )

      return () => clearTimeout(timer)
    },
    [
      command,
      connected,
      due,
      shown,
    ],
  )
}
