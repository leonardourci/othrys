import type { TitanState } from '#store/model.ts'
import { readEvents } from '#store/event-log.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { sentComments, type SentComment } from './comment-message.ts'
import type { SavedNote } from './note-reference.ts'

const catalogs = new WeakMap<TitanState, Map<string, Map<string, SavedNote>>>()

function commentsIn({ text }: { text: string }): SentComment[] {
  try {
    return sentComments({ text })?.comments ?? []
  } catch (error) {
    if (error instanceof SyntaxError) {
      return []
    }

    throw error
  }
}

export function savedNotes({
  titanId,
  card,
  state,
  ids,
}: {
  titanId: string
  card: string
  state: TitanState
  ids?: string[]
}): SavedNote[] {
  if (ids?.length === 0) {
    return []
  }

  let byChat = catalogs.get(state)

  if (!byChat) {
    byChat = new Map()
    catalogs.set(
      state,
      byChat,
    )
  }

  const key = JSON.stringify([
    titanId,
    card,
  ])
  let notes = byChat.get(key)

  if (!notes) {
    notes = new Map()

    for (const event of readEvents({
      titanId,
      cardId: card === TITAN_CARD ? undefined : card,
      types: [
        'card.replied',
        'titan.message',
      ],
    })) {
      if (!ownerActor({ actor: event.actor }) || localAgentName({ actor: event.actor })) {
        continue
      }

      if (event.type !== 'titan.message' && event.type !== 'card.replied') {
        continue
      }

      const chat = event.type === 'titan.message' ? event.data.task ?? TITAN_CARD : event.cardId
      const text = event.data.text

      if (chat !== card || !text || event.type === 'titan.message' && event.data.toOwner) {
        continue
      }

      for (const comment of commentsIn({ text })) {
        if (comment.id && !notes.has(comment.id)) {
          notes.set(
            comment.id,
            {
              id: comment.id,
              quote: comment.quote,
              words: comment.words,
              drawing: comment.drawing,
              source: comment.source,
            },
          )
        }
      }
    }

    byChat.set(
      key,
      notes,
    )
  }

  return ids === undefined ? [...notes.values()] : [...new Set(ids)].flatMap(id => {
    const note = notes.get(id)

    return note ? [note] : []
  })
}
