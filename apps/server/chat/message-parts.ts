import type { ThreadEntry } from './transcripts-read.ts'

// Transport parts rejoin before rendering or counting, including parts from different pages.
export function joinMessageParts({ entries }: { entries: ThreadEntry[] }): ThreadEntry[] {
  const result: ThreadEntry[] = []

  for (const entry of entries) {
    const prior = result.at(-1)

    if (entry.messageId && prior?.messageId === entry.messageId && prior.kind === entry.kind
      && (prior.part ?? 0) + prior.text.length === entry.part) {
      prior.text += entry.text
    } else {
      result.push({
        ...entry,
        id: entry.messageId && entry.part === 0 ? entry.messageId : entry.id,
      })
    }
  }

  return result
}
