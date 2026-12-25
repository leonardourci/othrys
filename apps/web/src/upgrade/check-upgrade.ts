import { useEffect } from 'react'
import type { Command } from '#web-connection/connection.ts'

export function askForUpgradeCheck({ command }: { command: Command }) {
  command({
    name: 'check-upgrade',
    args: [],
  }).catch(error => console.error(
    'Upgrade check request failed',
    error,
  ))
}

export function useUpgradeCheckOnReturn({ command }: { command: Command }) {
  useEffect(
    () => {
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
