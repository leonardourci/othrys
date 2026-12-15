import { ownerActor, reportActor } from '#core/actors.ts'
import { scanEvents } from '#core/event-log.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { joinMessageParts } from '#titan/history.ts'
import { nativeSources, nativeWindow } from '#titan/native-window.ts'
import { ownMessage } from '#titan/chat-messages.ts'
import type { ThreadEntry } from '#titan/transcripts-read.ts'
import { appendChat, type ChatInput } from './log.ts'
import { readChat } from './read.ts'

function eventEntries({ events }: { events: TitanEvent[] }): ChatInput[] {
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
          kind: 'milestone' as const,
          text: data.text,
        },
      ]
    }

    return ownerActor({ actor: event.actor }) && !reportActor({ actor: event.actor }) && text ? [
      {
        id: event.id,
        at: event.at,
        kind: 'owner' as const,
        text,
      },
    ] : []
  })
}

function transcriptChat({ entries }: { entries: ThreadEntry[] }): ChatInput[] {
  const shown = entries.filter(entry => entry.at && !entry.hidden)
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
      },
    ]
  })
}

// What a Titan thread page shows: the owner's messages (named by the message they answer), Titan's finished replies, its tool notes and its milestone lines.
// Entries still streaming are logged once they finish.
export function shownChat({ entries }: { entries: ThreadEntry[] }): ChatInput[] {
  const finished = entries.filter(entry => entry.streaming === undefined && entry.at
    && !entry.hidden)
  const owner = finished.filter(entry => ownMessage({ entry }) && !entry.othrys)
    .map((entry): ChatInput => ({
      id: entry.reference ?? entry.id,
      at: entry.sent ?? entry.at!,
      kind: 'owner',
      text: entry.text,
    }))
  const milestones = finished.filter(entry => entry.kind === 'divider').map((entry): ChatInput => ({
    id: entry.id,
    at: entry.at!,
    kind: 'milestone',
    text: entry.text,
  }))
  const agent = transcriptChat({ entries: finished.filter(entry => !ownMessage({ entry })) })

  return [
    ...owner,
    ...milestones,
    ...agent,
  ].filter(entry => entry.text.trim() !== '')
}

// Fills the gap a restart left: whatever Titan's log and transcripts hold after the log's last entry. A Titan with no chat log yet
// has nothing to fill; the history backfill owns what came before the log.
export async function catchUpChat({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Promise<void> {
  const last = readChat({
    titanId,
    limit: 1,
  }).lines[0]

  if (!last) {
    return
  }

  // An hour of overlap covers entries whose time is a little before the last one logged; ids skip what the log has.
  const from = new Date(Date.parse(last.at) - 3_600_000)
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
      state,
      card: TITAN_CARD,
    }),
    from: from.getTime(),
  }).entries

  await appendChat({
    titanId,
    entries: [
      ...eventEntries({ events }),
      ...transcriptChat({ entries: transcript }),
    ].sort((
      a,
      b,
    ) => a.at.localeCompare(b.at)),
  })
}
