import type { TitanState } from '#core/model.ts'
import type { TitanMessage } from './model.ts'
import type { ThreadEntry } from './transcripts-read.ts'
import { deliveredWords, normalized, ownMessage } from './chat-messages.ts'
import { titanConfig } from './config.ts'

// How many of the newest saved messages a page of the Titan chat is first built from.
export const MESSAGE_WINDOW = 32

export interface MessageIndex {
  titan: string
  // This Titan's messages, oldest first.
  sorted: TitanMessage[]
  positions: Map<string, number>
  // Where each message a transcript line could be a copy of sits, by the words it would have.
  byWords: Map<string, number[]>
}

// A state change leaves unchanged messages as the same objects, so their words are worked out once.
const words = new WeakMap<TitanMessage, Set<string>>()
const indexes = new WeakMap<TitanMessage[], MessageIndex>()

function wordsOf({ message }: { message: TitanMessage }): Set<string> {
  const known = words.get(message)

  if (known) {
    return known
  }

  const found = deliveredWords({ message })
  words.set(
    message,
    found,
  )

  return found
}

// Built from the state's message list, so a committed change or a restart builds it afresh.
export function messageIndex({ state }: { state: TitanState }): MessageIndex {
  const records = state.titanMessages ?? []
  const titan = titanConfig({ state }).titan.id
  const known = indexes.get(records)

  if (known?.titan === titan) {
    return known
  }

  const sorted = records.filter(message => message.titan === titan)
    .sort((
      a,
      b,
    ) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const positions = new Map<string, number>()
  const byWords = new Map<string, number[]>()

  sorted.forEach((
    message,
    position,
  ) => {
    positions.set(
      message.id,
      position,
    )

    for (const copy of wordsOf({ message })) {
      const found = byWords.get(copy) ?? []
      found.push(position)
      byWords.set(
        copy,
        found,
      )
    }
  })

  const index = {
    titan,
    sorted,
    positions,
    byWords,
  }
  indexes.set(
    records,
    index,
  )

  return index
}

// The messages from start to end, plus every older one a transcript line of the page can be the copy of: by the id the
// line records, or by its words, however long before it was sent.
export function windowMessages({
  index,
  start,
  end,
  transcript,
}: {
  index: MessageIndex
  start: number
  end: number
  transcript: ThreadEntry[]
}): TitanMessage[] {
  const older = new Set<number>()

  for (const entry of transcript) {
    const { inputUuid } = entry
    const recorded = inputUuid === undefined ? undefined : index.positions.get(inputUuid)

    if (recorded !== undefined && recorded < start) {
      older.add(recorded)
    }

    // A line recorded under a message of this read belongs to that message, whatever its words.
    const matchedById = recorded !== undefined && recorded < end

    if (matchedById || !ownMessage({ entry })) {
      continue
    }

    for (const position of index.byWords.get(normalized(entry)) ?? []) {
      const sentBefore = entry.at === undefined || index.sorted[position]!.at <= entry.at

      if (position < start && sentBefore) {
        older.add(position)
      }
    }
  }

  const matched = [...older].sort((
    a,
    b,
  ) => a - b).map(position => index.sorted[position]!)

  return [
    ...matched,
    ...index.sorted.slice(
      start,
      end,
    ),
  ]
}
