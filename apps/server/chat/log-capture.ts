import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { TITAN_ACTOR, localAgentName, ownerActor, reportActor } from '#titan/actors.ts'
import { prepareEvents, scanEvents } from '#store/event-log.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { joinMessageParts } from './message-parts.ts'
import { availableChatRows, nativeSources, nativeWindow, unavailableTranscript, type NativeSource } from './native-window.ts'
import { injectedInstructions, messageCopies, messageText, ownMessage, messageInConversation } from './chat-messages.ts'
import type { TitanMessage } from '#titan/model.ts'
import { messageReference } from './message-reference.ts'
import { transcriptRowsFrom, type ThreadEntry } from './transcripts-read.ts'
import { chatAuthor, type taskInputs } from './task-inputs.ts'
import { MESSAGE_WINDOW, messageIndex, windowMessages } from './message-index.ts'
import { newestChatLine, newestLogSource } from './log-rows.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { appendChat, chatDir, type ChatInput, type ChatLine } from './log.ts'
import { readChat } from './log-read.ts'

export const CATCH_UP_OVERLAP_MS = 60_000
const CAPTURE_ATTEMPTS = 3

const checkpointPath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'recovered.json',
)

function lastRecoveryStartedAt({ titanId }: { titanId: string }): number | undefined {
  const path = checkpointPath({ titanId })

  if (!existsSync(path)) {
    return undefined
  }

  try {
    const { at } = JSON.parse(readFileSync(
      path,
      'utf8',
    )) as { at: string }
    const time = Date.parse(at)

    return Number.isNaN(time) ? undefined : time
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

export function inConversationOrder({ entries }: { entries: ChatInput[] }) {
  return entries.filter(entry => entry.text.trim() !== '').sort((
    first,
    second,
  ) => first.at.localeCompare(second.at))
}

function messageChat({ message }: { message: TitanMessage }): ChatInput[] {
  if (message.kind === 'divider' || message.kind === 'routine' || message.actor === 'othrys') {
    return [
      {
        id: message.id,
        at: message.at,
        kind: 'milestone',
        text: message.text,
      },
    ]
  }

  const text = messageText({ message })
  const titan = message.actor === TITAN_ACTOR

  const owner = ownerActor({ actor: message.actor }) && !reportActor({ actor: message.actor })

  if (!titan && (!owner || !text)) {
    return []
  }

  return [
    {
      id: message.id,
      at: message.at,
      kind: titan ? 'agent' : 'owner',
      sender: localAgentName({ actor: message.actor }),
      text,
    },
  ]
}

function messagesSince({
  state,
  from,
}: {
  state: TitanState
  from?: string
}): ChatInput[] {
  return messageIndex({ state }).oldestFirst
    .filter(message => from === undefined || message.at >= from)
    .flatMap(message => messageChat({ message }))
}

export function eventEntries({
  events,
  task,
}: {
  events: TitanEvent[]
  task?: string
}): ChatInput[] {
  return events.flatMap(event => {
    if (event.type !== 'titan.message' || !messageInConversation({
      message: event.data,
      task,
    })) {
      return []
    }

    const lines = messageChat({
      message: {
        ...event.data,
        id: event.id,
        at: event.at,
        actor: event.actor,
      },
    })

    // In a card's log an unnamed agent line is the worker's own.
    return task === undefined ? lines : lines.map(line => ({
      ...line,
      sender: chatAuthor({ actor: event.actor }).sender,
    }))
  })
}

function copiesInEachSession({
  messages,
  transcript,
}: {
  messages: TitanMessage[]
  transcript: ThreadEntry[]
}): Set<ThreadEntry> {
  const sessions = Map.groupBy(
    transcript,
    ({ session }) => session,
  )
  const copied = new Set<ThreadEntry>()

  for (const sessionTranscript of sessions.values()) {
    const { claimed } = messageCopies({
      messages,
      transcript: sessionTranscript,
    })

    for (const entry of claimed) {
      copied.add(entry)
    }
  }

  return copied
}

export function transcriptChat({
  entries,
  state,
  authored = ({ entry }) => [
    {
      kind: 'owner',
      text: entry.text,
    },
  ],
}: {
  entries: ThreadEntry[]
  state: TitanState
  authored?: ReturnType<typeof taskInputs>
}): ChatInput[] {
  const parts = entries.filter(entry => entry.at && !entry.hidden && entry.streaming === undefined)
  const toolIds = new Map<string, string>()

  for (const entry of parts) {
    if (entry.kind === 'tool' && entry.messageId && entry.part === 0) {
      toolIds.set(
        entry.messageId,
        entry.id,
      )
    }
  }

  const joined = joinMessageParts({ entries: parts })
  const index = messageIndex({ state })
  const messages = windowMessages({
    index,
    start: Math.max(
      0,
      index.oldestFirst.length - MESSAGE_WINDOW,
    ),
    end: index.oldestFirst.length,
    transcript: joined,
  })
  const copied = copiesInEachSession({
    messages,
    transcript: joined,
  })
  const visible = joined.filter(entry => {
    if (entry.kind === 'tool' || entry.kind === 'message' && entry.role.startsWith('assistant')) {
      return true
    }

    const provider = state.sessions?.[entry.session ?? '']?.agent.provider
      ?? state.cards[TITAN_CARD]?.agent?.provider

    return ownMessage({ entry }) && !entry.othrys && !copied.has(entry)
      && !injectedInstructions({
        entry,
        provider,
      })
  })

  return visible.flatMap((entry): ChatInput[] => {
    if (!entry.at || entry.continued) {
      return []
    }

    const tool = entry.kind === 'tool'
    const id = tool ? toolIds.get(entry.id) ?? entry.id : entry.id

    const input: ChatInput = {
      id,
      at: entry.at,
      kind: tool ? 'tool' : 'agent',
      summary: entry.summary,
      text: tool ? `${entry.role}: ${entry.text}` : entry.text,
    }

    if (entry.session && entry.offset !== undefined) {
      input.src = {
        session: entry.session,
        offset: entry.offset,
        role: entry.role,
        reference: messageReference({
          session: entry.session,
          id: entry.id,
          messageId: entry.messageId,
        }),
        block: entry.block,
        call: entry.call,
        final: entry.final,
        refusals: entry.refusals,
      }
    }

    if (ownMessage({ entry })) {
      return authored({ entry }).map(message => ({
        ...input,
        ...message,
      }))
    }

    return [input]
  })
}

export function shownChat({
  conversation,
  transcript,
  state,
}: {
  state: TitanState
  conversation: ThreadEntry[]
  transcript: ThreadEntry[]
}): ChatInput[] {
  const entries: ChatInput[] = []

  for (const entry of conversation) {
    if (!entry.at || entry.hidden || entry.streaming !== undefined) {
      continue
    }

    if (entry.kind === 'divider') {
      entries.push({
        id: entry.id,
        at: entry.at,
        kind: 'milestone',
        text: entry.text,
      })
    } else if (ownMessage({ entry }) && !entry.othrys) {
      entries.push({
        id: entry.reference ?? entry.id,
        at: entry.sent ?? entry.at,
        kind: 'owner',
        sender: entry.sender,
        text: entry.text,
      })
    }
  }

  return inConversationOrder({
    entries: [
      ...entries,
      ...transcriptChat({
        entries: transcript,
        state,
      }),
    ],
  })
}

function catchUpStart({
  titanId,
  firstLogged,
}: {
  titanId: string
  firstLogged: ChatLine
}): Date {
  const checkpoint = lastRecoveryStartedAt({ titanId })

  return new Date(checkpoint === undefined
    ? Date.parse(firstLogged.at)
    : checkpoint - CATCH_UP_OVERLAP_MS)
}

export async function catchUpChat({
  titanId,
  closed,
  initialSpool,
  state,
}: {
  titanId: string
  initialSpool: Promise<void>
  state(): TitanState
  closed(): boolean
}): Promise<void> {
  await initialSpool

  if (closed()) {
    return
  }

  const firstLogged = readChat({
    titanId,
    after: 0,
    limit: 1,
  }).lines[0]

  await prepareEvents({ titanId })

  if (closed()) {
    return
  }

  const startedAt = Date.now()
  const from = firstLogged && catchUpStart({
    titanId,
    firstLogged,
  })
  const events = [
    ...scanEvents({
      titanId,
      atOrAfter: from?.toISOString(),
      types: ['titan.message'],
    }),
  ]
  const transcript = availableChatRows({
    titanId,
    sources: nativeSources({
      titanId,
      state: state(),
      card: TITAN_CARD,
    }),
    read: ({ source }) => nativeWindow({
      sources: [source],
      from: from?.getTime(),
      tools: true,
    }).entries,
  })

  await appendChat({
    dir: chatDir({ titanId }),
    entries: inConversationOrder({
      entries: [
        ...eventEntries({ events }),
        ...transcriptChat({
          entries: transcript,
          state: state(),
        }),
      ],
    }),
  })

  if (closed()) {
    return
  }

  privateDir({ dir: chatDir({ titanId }) })
  replaceFile({
    path: checkpointPath({ titanId }),
    text: JSON.stringify({ at: new Date(startedAt).toISOString() }),
  })
}

function sourceVersion({ sources }: { sources: NativeSource[] }): string {
  return JSON.stringify(sources.map(source => {
    try {
      const stat = statSync(
        source.path,
        { throwIfNoEntry: false },
      )

      return [
        source.session,
        source.path,
        stat?.ino,
        stat?.size,
        stat?.mtimeMs,
        stat?.ctimeMs,
      ]
    } catch (error) {
      if (!unavailableTranscript({ error })) {
        throw error
      }

      return [
        source.session,
        source.path,
        'unavailable',
      ]
    }
  }))
}

export async function captureCurrentChat({
  titanId,
  state,
}: {
  titanId: string
  state(): TitanState
}): Promise<void> {
  const card = state().cards[TITAN_CARD]

  if (!card) {
    return
  }

  await prepareEvents({ titanId })

  let observed: string | undefined

  for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
    const current = state()
    const latest = newestLogSource({ titanId })
    const sources = nativeSources({
      titanId,
      state: current,
      card: TITAN_CARD,
    })
    const version = sourceVersion({ sources })
    const sourceIndex = latest === undefined ? 0
      : sources.findIndex(source => source.session === latest.session)
    const transcript = availableChatRows({
      titanId,
      sources: sources.slice(Math.max(
        0,
        sourceIndex,
      )),
      read: ({ source }) => transcriptRowsFrom({
        path: source.path,
        session: source.session,
        from: source.session === latest?.session ? latest : undefined,
      }).map(candidate => candidate.item),
    })
    const { positions } = messageIndex({ state: current })
    const newest = positions.size ? newestChatLine({
      titanId,
      matches: ({ line }) => !line.src && positions.has(line.id),
    })?.at : undefined
    const from = newest && new Date(Date.parse(newest) - CATCH_UP_OVERLAP_MS).toISOString()
    const messages = messagesSince({
      state: current,
      from,
    })

    await appendChat({
      dir: chatDir({ titanId }),
      entries: inConversationOrder({
        entries: [
          ...messages,
          ...transcriptChat({
            entries: transcript,
            state: current,
          }),
        ],
      }),
    })

    const afterAppend = state()
    observed = sourceVersion({
      sources: nativeSources({
        titanId,
        state: afterAppend,
        card: TITAN_CARD,
      }),
    })

    const sameMessages = current.titanMessages === afterAppend.titanMessages
      || JSON.stringify(messages) === JSON.stringify(messagesSince({
        state: afterAppend,
        from,
      }))

    if (version === observed && sameMessages) {
      return
    }
  }

  throw new TitanError({
    code: 'THREAD_SUPERSEDED',
    message: 'The transcript changed during conversation capture',
    cause: observed,
  })
}
