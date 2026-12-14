import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ownerActor, reportActor } from '#core/actors.ts'
import { scanEvents } from '#core/event-log.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { readTranscript } from '#workers/transcript-read.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { joinMessageParts } from '#titan/history.ts'
import { nativeSources } from '#titan/native-window.ts'
import { recordEntries, type ThreadEntry } from '#titan/transcripts-read.ts'
import { appendChat, chatDir, type ChatInput } from './log.ts'

const READ_BYTES = 256 * 1024
// One feed run reads this many chunks per transcript, then asks to run again.
const RUN_CHUNKS = 4

interface Cursor {
  // The last Titan log event the chat log took.
  seq: number
  // Where the feed stands in each transcript.
  transcripts: Record<string, {
    pos: number
    identity: string
  }>
}

const cursorPath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'cursor.json',
)

function readCursor({ titanId }: { titanId: string }): Cursor {
  const path = cursorPath({ titanId })

  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(
        path,
        'utf8',
      )) as Cursor
    } catch {
      // A damaged cursor starts over; ids the log already holds are skipped.
    }
  }

  return {
    seq: 0,
    transcripts: {},
  }
}

function saveCursor({
  titanId,
  cursor,
}: {
  titanId: string
  cursor: Cursor
}) {
  privateDir({ dir: chatDir({ titanId }) })
  replaceFile({
    path: cursorPath({ titanId }),
    text: JSON.stringify(cursor),
  })
}

// What an owner's message or a milestone line says in chat; Titan's own messages and worker reports show elsewhere.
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

// What an agent said or did in one transcript read: its replies and a one-line note for each tool call or result.
function transcriptChat({ entries }: { entries: ThreadEntry[] }): ChatInput[] {
  const shown = entries.filter(entry => entry.at && !entry.hidden && !entry.continued
    && (entry.kind === 'tool' || (entry.kind === 'message' && entry.role.startsWith('assistant'))))
  const joined = [
    ...joinMessageParts({ entries: shown.filter(entry => entry.kind === 'message') }),
    ...shown.filter(entry => entry.kind === 'tool'),
  ]

  return joined.sort((
    a,
    b,
  ) => a.at!.localeCompare(b.at!)).map(entry => ({
    id: entry.id,
    at: entry.at!,
    kind: entry.kind === 'tool' ? 'tool' as const : 'agent' as const,
    text: entry.kind === 'tool' ? `${entry.role}: ${entry.text}` : entry.text,
  }))
}

// Adds what is new in Titan's log and transcripts to its chat log, and tells whether more waits for another run.
export async function feedChat({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Promise<boolean> {
  const cursor = readCursor({ titanId })
  const events = [
    ...scanEvents({
      titanId,
      after: cursor.seq,
      types: ['titan.message'],
    }),
  ]

  const batch = eventEntries({ events })

  cursor.seq = events.at(-1)?.seq ?? cursor.seq

  let more = false

  for (const source of nativeSources({
    titanId,
    state,
    card: TITAN_CARD,
  })) {
    const held = cursor.transcripts[source.path] ?? {
      pos: 0,
      identity: '',
    }

    for (let chunk = 0; chunk < RUN_CHUNKS; chunk++) {
      const read = readTranscript({
        cursor: {
          source: source.path,
          ...held,
        },
        maxBytes: READ_BYTES,
      })

      if (!read) {
        break
      }

      const entries = read.lines.flatMap(line => recordEntries({
        record: line.record,
        offset: line.pos,
        path: source.path,
        session: source.session,
        tools: true,
        thinking: false,
      }))

      batch.push(...transcriptChat({ entries }))
      held.pos = read.end
      held.identity = read.identity
      cursor.transcripts[source.path] = held

      if (read.end >= read.size) {
        break
      }

      more = chunk === RUN_CHUNKS - 1
    }
  }

  // One batch, so the owner's words and Titan's replies land in the order they happened.
  await appendChat({
    titanId,
    entries: batch.sort((
      a,
      b,
    ) => a.at.localeCompare(b.at)),
  })
  saveCursor({
    titanId,
    cursor,
  })

  return more
}
