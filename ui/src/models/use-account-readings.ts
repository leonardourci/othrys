import { useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import { DISPATCH_CHANGED } from '#web-workers/heads-dispatch.ts'
import type { AccountView } from './account-status.tsx'

// Each account as `othrys usage` reads it, read again when an account or level changes.
export function useAccountReadings({ command }: { command: Command }) {
  const [
    accounts,
    setAccounts,
  ] = useState<AccountView[]>()
  const [
    error,
    setError,
  ] = useState<string>()

  useEffect(
    () => {
      let active = true

      const load = () => {
        command({
          name: 'usage',
          args: [
            '--period',
            'today',
          ],
        }).then(
          receipt => {
            if (active) {
              setAccounts(receipt.accounts as AccountView[]); setError(undefined)
            }
          },
          (failure: Error) => {
            if (active) {
              setError(failure.message)
            }
          },
        )
      }

      load()
      window.addEventListener(
        DISPATCH_CHANGED,
        load,
      )

      return () => {
        active = false
        window.removeEventListener(
          DISPATCH_CHANGED,
          load,
        )
      }
    },
    [command],
  )

  return {
    accounts,
    error,
  }
}
