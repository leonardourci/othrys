import { transcriptProvider } from '#accounts/usage.ts'
import type { TranscriptUsageReader } from '#agents/provider.ts'

export type { RecordedUsage } from '#agents/provider.ts'

export interface UsageReader extends TranscriptUsageReader {
  provider: string
  read({
    reader,
    value,
  }: {
    reader: TranscriptUsageReader
    value: unknown
  }): void
}

export const usageReader = ({ provider }: { provider: string }): UsageReader => ({
  provider,
  read: transcriptProvider({ provider }),
  rows: [],
  messages: new Map(),
  previousTotal: 0,
  tasks: [],
  current: {},
})

export function readUsage({
  reader,
  value,
}: {
  reader: UsageReader
  value: unknown
}): void {
  reader.read({
    reader,
    value,
  })
}
