import type { ThreadEntry } from './transcripts-read.ts'

interface Sent {
  at: string
  sentSeq?: number
}

// Messages that leave the queue together share one time, so their log position tells which went first.
export const sendOrder = ({
  first,
  second,
}: {
  first: Sent
  second: Sent
}) => first.at.localeCompare(second.at) || (first.sentSeq ?? 0) - (second.sentSeq ?? 0)

export function threadEntryOrder({
  first,
  second,
}: {
  first: ThreadEntry
  second: ThreadEntry
}) {
  const time = (first.at ?? '').localeCompare(second.at ?? '')

  if (time || first.session !== second.session) {
    return time
  }

  if (first.offset === undefined || second.offset === undefined) {
    return 0
  }

  return first.offset - second.offset
    || (first.block ?? 0) - (second.block ?? 0)
    || (first.part ?? 0) - (second.part ?? 0)
}
