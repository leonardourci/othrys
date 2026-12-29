import { useEffect, useState } from 'react'
import type { HypnosHistoryReceipt, HypnosSummaryReceipt } from '#hypnos/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { useHypnos } from './resource.ts'

export interface SummaryConnection {
  command: Command
  connected: boolean
}

interface Reading<T> {
  value?: T
  error?: string
}

export function usePeriodRead<T extends HypnosHistoryReceipt | HypnosSummaryReceipt>({
  command,
  connected,
  period,
}: SummaryConnection & { period?: string }) {
  const { confirmed } = useHypnos()
  const [
    reading,
    setReading,
  ] = useState<Reading<T>>({})
  const revision = confirmed?.revision
  const epoch = confirmed?.epoch

  useEffect(
    () => {
      if (!connected) {
        return
      }

      let current = true
      const args = period ? [
        '--summary',
        '--period',
        period,
      ] : ['--history']
      command({
        name: 'hypnos',
        args,
      }).then(receipt => {
        if (current) {
          setReading({ value: receipt as T })
        }
      })
        .catch((error: Error) => {
          if (current) {
            setReading(previous => ({
              ...previous,
              error: error.message,
            }))
          }
        })

      return () => {
        current = false
      }
    },
    [
      command,
      connected,
      period,
      epoch,
      revision,
    ],
  )

  return connected ? reading : {
    ...reading,
    error: 'Offline. Waiting to reconnect…',
  }
}
