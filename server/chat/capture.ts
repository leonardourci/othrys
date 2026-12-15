import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TITAN_ACTOR, ownerActor, reportActor } from '#core/actors.ts'
import { scanEvents } from '#core/event-log.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { joinMessageParts } from '#titan/history.ts'
import { nativeSources, nativeWindow } from '#titan/native-window.ts'
import { messageEntry, ownMessage } from '#titan/chat-messages.ts'
import type { TitanMessage } from '#titan/model.ts'
import { messageReference } from '#titan/message-reference.ts'
import { threadSources, transcriptRowsFrom, type ThreadEntry } from '#titan/transcripts-read.ts'
import { messageIndex } from '#titan/message-index.ts'
import { newestLogSource } from './rows.ts'
import { backfillChat } from './backfill.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { appendChat, chatDir, type ChatInput } from './log.ts'
import { readChat } from './read.ts'

const CATCH_UP_OVERLAP_MS = 60_000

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

function inConversationOrder({ entries }: { entries: ChatInput[] }) {
  return entries.filter(entry => entry.text.trim() !== '').sort((
    first,
    second,
  ) => first.at.localeCompare(second.at))
}

function messageChat({ message }: { message: TitanMessage }): ChatInput[] {
  const text = messageEntry({
    message,
    boundaries: true,
  }).text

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

  if (message.actor === TITAN_ACTOR) {
    return [
      {
        id: message.id,
        at: message.at,
        kind: 'agent',
        text,
      },
    ]
  }

  return ownerActor({ actor: message.actor }) && !reportActor({ actor: message.actor }) && text
    ? [
      {
        id: message.id,
        at: message.at,
        kind: 'owner',
        text,
      },
    ]
    : []
}

export function eventEntries({ events }: { events: TitanEvent[] }): ChatInput[] {
  return events.flatMap(event => event.type === 'titan.message' ? messageChat({
    message: {
      ...event.data,
      id: event.id,
      at: event.at,
      actor: event.actor,
    },
  }) : [])
}

export function transcriptChat({ entries }: { entries: ThreadEntry[] }): ChatInput[] {
  const shown = entries.filter(entry => entry.at && !entry.hidden && entry.streaming === undefined)
  const visible = shown.filter(entry => entry.kind === 'tool'
    || (entry.kind === 'message' && entry.role.startsWith('assistant')))
  const toolIds = new Map<string, string>()

  for (const entry of visible) {
    if (entry.kind === 'tool' && entry.messageId && entry.part === 0) {
      toolIds.set(
        entry.messageId,
        entry.id,
      )
    }
  }

  const joined = joinMessageParts({ entries: visible })

  return joined.flatMap((entry): ChatInput[] => {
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
      }
    }

    return [input]
  })
}

export function shownChat({
  conversation,
  transcript,
}: {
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
        text: entry.text,
      })
    }
  }

  return inConversationOrder({
    entries: [
      ...entries,
      ...transcriptChat({ entries: transcript }),
    ],
  })
}

export async function catchUpChat({
  titanId,
  initialSpool,
  state,
}: {
  titanId: string
  initialSpool: Promise<void>
  state(): TitanState
}): Promise<void> {
  const first = readChat({
    titanId,
    after: 0,
    limit: 1,
  }).lines[0]

  if (!first) {
    return
  }

  await initialSpool
  const startedAt = Date.now()
  const checkpoint = lastRecoveryStartedAt({ titanId })
  const from = new Date(checkpoint === undefined
    ? Date.parse(first.at)
    : checkpoint - CATCH_UP_OVERLAP_MS)
  const events = [
    ...scanEvents({
      titanId,
      atOrAfter: from.toISOString(),
      types: ['titan.message'],
    }),
  ]
  const transcript = nativeWindow({
    sources: nativeSources({
      titanId,
      state: state(),
      card: TITAN_CARD,
    }),
    from: from.getTime(),
  }).entries

  await appendChat({
    titanId,
    entries: inConversationOrder({
      entries: [
        ...eventEntries({ events }),
        ...transcriptChat({ entries: transcript }),
      ],
    }),
  })
  privateDir({ dir: chatDir({ titanId }) })
  replaceFile({
    path: checkpointPath({ titanId }),
    text: JSON.stringify({ at: new Date(startedAt).toISOString() }),
  })
}

export async function captureCurrentChat({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Promise<void> {
  const card = state.cards[TITAN_CARD]

  if (!card) {
    return
  }

  await backfillChat({
    titanId,
    state,
  })
  const latest = newestLogSource({ titanId })
  const sources = threadSources({
    titanId,
    state,
    card,
  }).reverse()
  const sourceIndex = latest === undefined ? 0
    : sources.findIndex(source => source.session === latest.session)
  const transcript = sources.slice(Math.max(
    0,
    sourceIndex,
  )).flatMap(source => {
    if (!source.path || !source.session || !existsSync(source.path)) {
      return []
    }

    return transcriptRowsFrom({
      path: source.path,
      session: source.session,
      from: source.session === latest?.session ? latest : undefined,
    }).map(candidate => candidate.item)
  })
  const lastOwner = readChat({
    titanId,
    kinds: [
      'owner',
      'milestone',
    ],
    limit: 1,
  }).lines.at(-1)
  const messages = messageIndex({ state }).oldestFirst
    .filter(message => lastOwner === undefined || message.at >= lastOwner.at)
    .flatMap(message => messageChat({ message }))

  await appendChat({
    titanId,
    entries: inConversationOrder({
      entries: [
        ...messages,
        ...transcriptChat({ entries: transcript }),
      ],
    }),
  })
}
