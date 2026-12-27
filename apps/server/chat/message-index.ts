import type { TitanState } from '#store/model.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { ThreadEntry } from './transcripts-read.ts'
import { deliveredWords, messageInConversation, normalizedMessageText, ownMessage } from './chat-messages.ts'
import { titanConfig } from '#titan/config.ts'
import { sendOrder } from './thread-order.ts'

export const MESSAGE_WINDOW = 32

export interface MessageIndex {
  titan: string
  oldestFirst: TitanMessage[]
  positions: Map<string, number>
  positionsByDeliveredWords: Map<string, number[]>
}

const indexesByMessageList = new WeakMap<TitanMessage[], Map<string, MessageIndex>>()

export function messageIndex({
  state,
  task,
}: {
  state: TitanState
  task?: string
}): MessageIndex {
  const records = state.titanMessages ?? []
  const titan = titanConfig({ state }).titan.id
  const scope = `${titan}\0${task ?? ''}`
  const indexes = indexesByMessageList.get(records) ?? new Map<string, MessageIndex>()
  const known = indexes.get(scope)

  if (known) {
    return known
  }

  const oldestFirst = records.filter(message => message.titan === titan
    && messageInConversation({
      message,
      task,
    }))
    .sort((
      first,
      second,
    ) => sendOrder({
      first,
      second,
    }))
  const positions = new Map<string, number>()
  const positionsByDeliveredWords = new Map<string, number[]>()

  oldestFirst.forEach((
    message,
    position,
  ) => {
    positions.set(
      message.id,
      position,
    )

    for (const copy of deliveredWords({ message })) {
      const found = positionsByDeliveredWords.get(copy)

      if (found) {
        found.push(position)
        continue
      }

      positionsByDeliveredWords.set(
        copy,
        [position],
      )
    }
  })

  const index = {
    titan,
    oldestFirst,
    positions,
    positionsByDeliveredWords,
  }
  indexes.set(
    scope,
    index,
  )
  indexesByMessageList.set(
    records,
    indexes,
  )

  return index
}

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
  const window = index.oldestFirst.slice(
    start,
    end,
  )

  if (start === 0) {
    return window
  }

  const olderMatches = new Map<number, TitanMessage>()

  for (const entry of transcript) {
    const { inputUuid } = entry
    const recorded = inputUuid === undefined ? undefined : index.positions.get(inputUuid)

    if (recorded !== undefined && recorded < end) {
      const message = index.oldestFirst[recorded]

      if (recorded < start && message) {
        olderMatches.set(
          recorded,
          message,
        )
      }

      continue
    }

    if (!ownMessage({ entry })) {
      continue
    }

    const words = normalizedMessageText(entry)
    const matchingPositions = index.positionsByDeliveredWords.get(words) ?? []

    for (const position of matchingPositions) {
      if (position >= start) {
        break
      }

      const message = index.oldestFirst[position]

      if (message && (entry.at === undefined || message.at <= entry.at)) {
        olderMatches.set(
          position,
          message,
        )
      }
    }
  }

  const matched = [...olderMatches].sort((
    [first],
    [second],
  ) => first - second).map(([
    , message,
  ]) => message)

  return [
    ...matched,
    ...window,
  ]
}
