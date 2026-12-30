import { splitInboxInput } from '#messages/inbox-notice.ts'
import { steeringText } from '#messages/steering-text.ts'
import { startedByOthrys } from '#messages/task-messages.ts'
import { redact, withoutInjected } from '#oracle/text.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { OTHRYS_ACTOR, localAgentName, ownerWrote } from '#titan/actors.ts'
import type { ChatInput } from './log.ts'
import type { ThreadEntry } from './transcripts-read.ts'

interface SentMessage {
  id: string
  at: string
  actor: string
  text: string
}

type AuthoredInput = Pick<ChatInput, 'kind' | 'sender' | 'text'> & { id?: string }

const PARAGRAPH = '\n\n'

const comparable = ({ text }: { text: string }) => redact({ text: withoutInjected({ text }) })

export function chatAuthor({ actor }: { actor: string }): Pick<ChatInput, 'kind' | 'sender'> {
  if (ownerWrote({ actor })) {
    return {
      kind: 'owner',
      sender: localAgentName({ actor }),
    }
  }

  return {
    kind: actor === OTHRYS_ACTOR ? 'milestone' : 'agent',
    sender: actor,
  }
}

function sentReplies({ events }: { events: TitanEvent[] }): Map<string, SentMessage> {
  const replies = new Map<string, SentMessage>()

  for (const event of events) {
    if (event.type === 'card.replied' && event.data.text && !replies.has(event.data.reply)) {
      replies.set(
        event.data.reply,
        {
          id: event.data.reply,
          at: event.at,
          actor: event.actor,
          text: comparable({ text: event.data.text }),
        },
      )
    }
  }

  return replies
}

function opensWith({
  text,
  message,
}: {
  text: string
  message: SentMessage
}): boolean {
  return message.text !== '' && (text === message.text || text.startsWith(`${message.text}${PARAGRAPH}`))
}

// Who wrote each input in a worker's transcript, where a harness records every input as the user's.
export function taskInputs({
  card,
  events,
  state,
}: {
  card: Card
  events: TitanEvent[]
  state: TitanState
}) {
  const replies = sentReplies({ events })
  const inbox = new Map((card.steering ?? []).map(message => [
    message.id,
    {
      id: message.id,
      at: message.at,
      actor: message.source,
      text: replies.get(message.reply ?? '')?.text ?? comparable({ text: message.text }),
    },
  ]))

  const openingMessage = ({
    text,
    entry,
  }: {
    text: string
    entry: ThreadEntry
  }) => {
    const [longest] = [...replies.values()]
      .filter(message => opensWith({
        text,
        message,
      }) && (entry.at === undefined || message.at <= entry.at))
      .sort((
        first,
        second,
      ) => second.text.length - first.text.length || second.at.localeCompare(first.at))

    return longest
  }

  const directMessages = ({
    text,
    entry,
  }: {
    text: string
    entry: ThreadEntry
  }): SentMessage[] => {
    const found: SentMessage[] = []
    let rest = text.trim()
    const recorded = replies.get(entry.inputUuid ?? '')

    if (rest && recorded) {
      return [recorded]
    }

    while (rest) {
      const message = openingMessage({
        text: rest,
        entry,
      })

      if (!message) {
        break
      }

      found.push(message)
      rest = rest.slice(message.text.length).trim()
    }

    return found
  }

  return ({ entry }: { entry: ThreadEntry }): AuthoredInput[] => {
    const {
      before,
      ids,
    } = splitInboxInput({
      text: entry.text,
      task: card.id,
    })
    const messages = [
      ...directMessages({
        text: before,
        entry,
      }),
      ...ids.flatMap(id => inbox.get(id) ?? []),
    ]

    if (messages.length) {
      return messages.map(({
        id,
        actor,
        text,
      }) => ({
        ...chatAuthor({ actor }),
        id: `input:${id}`,
        text,
      }))
    }

    const agent = state.sessions?.[entry.session ?? '']?.agent ?? card.agent
    const written = startedByOthrys({ agent }) || steeringText({ text: entry.text })
      ? OTHRYS_ACTOR : 'cli'

    return [
      {
        ...chatAuthor({ actor: written }),
        text: entry.text,
      },
    ]
  }
}
