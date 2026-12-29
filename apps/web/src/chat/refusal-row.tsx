import { refusalSummary } from '#chat/refusal.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { clock } from '#web-shared/time.ts'
import { TraceText } from './trace-row.tsx'

export function RefusalRow({
  entry,
  refusals,
}: {
  entry: ThreadEntry
  refusals: number
}) {
  const parts = [refusalSummary(entry)]

  if (refusals > 1) {
    parts.push(`${refusals} times`)
  }

  if (entry.at) {
    parts.push(clock({ at: entry.at }))
  }

  return (
    <details className="refusal text-ui">
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 py-1 text-red [&::-webkit-details-marker]:hidden [&>svg]:shrink-0">
        <Icon name="error" size={ICON_SIZE.inline} />
        <span className="min-w-0 wrap-anywhere">{parts.join(' · ')}</span>
      </summary>
      <TraceText>{entry.text}</TraceText>
    </details>
  )
}
