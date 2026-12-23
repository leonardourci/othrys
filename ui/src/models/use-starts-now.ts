import { useEffect, useState } from 'react'
import { canonical } from '#workers/dispatch-check.ts'
import type { LevelNow } from '#workers/dispatch.ts'
import type { Command } from '#web-app/connection.ts'

// Waits for a pause in edits before asking which model each level would start.
const NOW_DELAY_MS = 600

interface Starts {
  levels?: LevelNow[]
  error?: string
}

export function useStartsNow({
  command,
  document,
  ready,
}: {
  command: Command
  document: unknown
  ready: boolean
}): Starts | undefined {
  const key = ready ? canonical({ value: document }) : ''
  const [
    found,
    setFound,
  ] = useState<Starts & { key: string }>()

  useEffect(
    () => {
      if (!key) {
        return
      }

      let active = true
      const timer = setTimeout(
        () => {
          void command({
            name: 'rule',
            args: [
              'now',
              '--json',
              key,
            ],
          }).then(
            receipt => {
              if (active) {
                setFound({
                  key,
                  levels: receipt.levels as LevelNow[],
                })
              }
            },
            (error: Error) => {
              if (active) {
                setFound({
                  key,
                  error: error.message,
                })
              }
            },
          )
        },
        NOW_DELAY_MS,
      )

      return () => {
        active = false
        clearTimeout(timer)
      }
    },
    [
      command,
      key,
    ],
  )

  return found?.key === key ? found : undefined
}
