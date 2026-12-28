import type { TitanState } from '#store/model.ts'
import { followEventFacts } from '#store/event-log.ts'
import { nativeHome } from '#store/native-home.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { removedFromQueue } from '#messages/queue/order.ts'
import { waitingTitanMessages } from '#messages/queue/state.ts'
import { waitingCardInput } from '#workers/model.ts'
import { sentComments, type SentComment } from './comment-message.ts'
import type { SavedNote } from './note-reference.ts'

interface NoteOrigin {
  kind: 'message' | 'reply'
  id: string
  text: string
}

interface NoteCatalog {
  follow: ReturnType<typeof followEventFacts>
  chats: Map<string, Map<string, NoteOrigin[]>>
}

const catalogs = new WeakMap<ReturnType<typeof nativeHome>, Map<string, NoteCatalog>>()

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

function catalogFor({ titanId }: { titanId: string }): NoteCatalog {
  const home = nativeHome()
  let titans = catalogs.get(home)

  if (!titans) {
    titans = new Map()
    catalogs.set(
      home,
      titans,
    )
  }

  let catalog = titans.get(titanId)

  if (!catalog) {
    catalog = {
      follow: followEventFacts({
        titanId,
        types: [
          'card.replied',
          'titan.message',
        ],
      }),
      chats: new Map(),
    }
    titans.set(
      titanId,
      catalog,
    )
  }

  const {
    events,
    restarted,
  } = catalog.follow()

  if (restarted) {
    catalog.chats.clear()
  }

  for (const event of events) {
    if (!ownerActor({ actor: event.actor }) || localAgentName({ actor: event.actor })) {
      continue
    }

    if (event.type !== 'titan.message' && event.type !== 'card.replied') {
      continue
    }

    if (!event.data.text || event.type === 'titan.message' && event.data.toOwner) {
      continue
    }

    const chat = event.type === 'titan.message' ? event.data.task ?? TITAN_CARD : event.cardId
    let notes = catalog.chats.get(chat)

    if (!notes) {
      notes = new Map()
      catalog.chats.set(
        chat,
        notes,
      )
    }

    const origin: NoteOrigin = event.type === 'titan.message'
      ? {
        kind: 'message',
        id: event.id,
        text: event.data.enteredText ?? event.data.text,
      }
      : {
        kind: 'reply',
        id: event.data.reply,
        text: event.data.enteredText ?? event.data.text,
      }

    for (const comment of commentsIn({ text: origin.text })) {
      if (!comment.id) {
        continue
      }

      const sources = notes.get(comment.id) ?? []

      if (!sources.some(source => source.kind === origin.kind && source.id === origin.id)) {
        sources.push(origin)
        notes.set(
          comment.id,
          sources,
        )
      }
    }
  }

  return catalog
}

function currentText({
  source,
  state,
  card,
}: {
  source: NoteOrigin
  state: TitanState
  card: string
}): string | undefined {
  if (source.kind === 'message') {
    const message = state.titanMessages?.find(message => message.id === source.id)

    if (message?.removed) {
      return
    }

    return message?.enteredText ?? message?.text ?? source.text
  }

  const reply = state.cards[card]?.replies?.find(reply => reply.id === source.id)

  return removedFromQueue({ reply }) ? undefined : reply?.enteredText ?? reply?.text ?? source.text
}

export function savedNotes({
  titanId,
  card,
  state,
  ids,
  delivered = false,
}: {
  titanId: string
  card: string
  state: TitanState
  // Every note of the chat when left out.
  ids?: string[]
  // Leave out what still waits in a queue: no agent has read it.
  delivered?: boolean
}): SavedNote[] {
  if (ids && !ids.length) {
    return []
  }

  const notes = catalogFor({ titanId }).chats.get(card)
  const parsed = new Map<string, SentComment[]>()
  const waiting = new Set(delivered ? [
    ...waitingTitanMessages({ state }).map(message => message.id),
    ...(state.cards[card]?.replies ?? []).filter(reply => waitingCardInput({ reply }))
      .map(reply => reply.id),
  ] : [])

  return [...new Set(ids ?? notes?.keys())].flatMap(id => {
    for (const source of notes?.get(id) ?? []) {
      if (waiting.has(source.id)) {
        continue
      }

      const text = currentText({
        source,
        state,
        card,
      })

      if (!text) {
        continue
      }

      let comments = parsed.get(text)

      if (!comments) {
        comments = commentsIn({ text })
        parsed.set(
          text,
          comments,
        )
      }

      const note = comments.find(comment => comment.id === id)

      if (note) {
        return [
          {
            id,
            quote: note.quote,
            words: note.words,
            drawing: note.drawing,
            source: note.source,
          },
        ]
      }
    }

    return []
  })
}
