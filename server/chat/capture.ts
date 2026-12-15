import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ownerActor, reportActor } from '#core/actors.ts'
import { scanEvents } from '#core/event-log.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { joinMessageParts } from '#titan/history.ts'
import { nativeSources, nativeWindow } from '#titan/native-window.ts'
import { ownMessage } from '#titan/chat-messages.ts'
import { messageReference } from '#titan/message-reference.ts'
import type { ThreadEntry } from '#titan/transcripts-read.ts'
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

export function eventEntries({ events }: { events: TitanEvent[] }): ChatInput[] {
  return events.flatMap((event): ChatInput[] => {
    if (event.type !== 'titan.message') {
      return []
    }

    const { data } = event
    const text = [
      data.enteredText ?? data.text,
      data.details,
    ].filter(Boolean).join('\n\n')

    if (data.kind === 'divider' || data.kind === 'routine') {
      return [
        {
          id: event.id,
          at: event.at,
          kind: 'milestone',
          text: data.text,
        },
      ]
    }

    return ownerActor({ actor: event.actor }) && !reportActor({ actor: event.actor }) && text ? [
      {
        id: event.id,
        at: event.at,
        kind: 'owner',
        text,
      },
    ] : []
  })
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

    return [
      {
        id,
        at: entry.at,
        kind: tool ? 'tool' : 'agent',
        text: tool ? `${entry.role}: ${entry.text}` : entry.text,
        ...entry.session && entry.offset !== undefined ? {
          src: {
            session: entry.session,
            offset: entry.offset,
            role: entry.role,
            reference: messageReference({
              session: entry.session,
              id: entry.id,
              messageId: entry.messageId,
            }),
            ...entry.block === undefined ? {} : { block: entry.block },
            ...entry.call === undefined ? {} : { call: entry.call },
            ...entry.final === undefined ? {} : { final: entry.final },
          },
        } : {},
      },
    ]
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
