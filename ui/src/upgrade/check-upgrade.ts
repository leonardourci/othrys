import { useEffect } from 'react'
import type { Command } from '#web-app/connection.ts'

// Losing this ask is safe: the server still checks every day and on the owner's next return.
export function askForUpgradeCheck({ command }: { command: Command }) {
  command({
    name: 'check-upgrade',
    args: [],
  }).catch(() => {})
}

// One ask each time the owner comes back to the app; the server decides whether a check runs.
export function useUpgradeCheckOnReturn({ command }: { command: Command }) {
  useEffect(
    () => {
      // Coming back usually shows the page and focuses the window together; the second of the pair finds nothing away.
      let away = false

      const left = () => {
        away = true
      }

      const returned = () => {
        if (!away || document.visibilityState !== 'visible') {
          return
        }

        away = false
        askForUpgradeCheck({ command })
      }

      const visibilityChanged = () => {
        if (document.visibilityState === 'hidden') {
          left()
        } else {
          returned()
        }
      }

      document.addEventListener(
        'visibilitychange',
        visibilityChanged,
      )
      window.addEventListener(
        'blur',
        left,
      )
      window.addEventListener(
        'focus',
        returned,
      )

      return () => {
        document.removeEventListener(
          'visibilitychange',
          visibilityChanged,
        )
        window.removeEventListener(
          'blur',
          left,
        )
        window.removeEventListener(
          'focus',
          returned,
        )
      }
    },
    [command],
  )
}
