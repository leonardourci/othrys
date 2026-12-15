import { existsSync, readFileSync, statSync } from 'node:fs'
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
import { appendChat, chatDir, chatLogPath, type ChatInput } from './log.ts'

const READ_BYTES = 64 * 1024
const RUN_CHUNKS = 4

interface Cursor {
  seq: number
  transcripts: Record<string, {
    pos: number
    identity: string
  }>
}

const cursorPath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'cursor.json',
)

function readCursor({ titanId }: { titanId: string }): Cursor | undefined {
  const path = cursorPath({ titanId })

  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(
        path,
        'utf8',
      )) as Cursor
    } catch (error) {
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'

      if (!(error instanceof SyntaxError) && !missing) {
        throw error
      }
    }
  }

  return undefined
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
  const shown = entries.filter(entry => entry.at && !entry.hidden && !entry.continued
    && (entry.kind === 'tool' || (entry.kind === 'message' && entry.role.startsWith('assistant'))))
  const joined = [
    ...joinMessageParts({ entries: shown.filter(entry => entry.kind === 'message') }),
    ...shown.filter(entry => entry.kind === 'tool'),
  ]

  return joined.flatMap((entry): ChatInput[] => {
    if (!entry.at) {
      return []
    }

    const tool = entry.kind === 'tool'

    return [
      {
        id: entry.id,
        at: entry.at,
        kind: tool ? 'tool' : 'agent',
        text: tool ? `${entry.role}: ${entry.text}` : entry.text,
      },
    ]
  })
}

export async function feedChat({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Promise<boolean> {
  const saved = readCursor({ titanId })
  const fresh = !saved && !existsSync(chatLogPath({ titanId }))
  // A first run takes the log and transcripts as they stand and captures only what comes after; the backfill owns older history.
  // A lost cursor beside a log replays from the start, and the ids the log holds skip what it already has.
  const cursor: Cursor = saved ?? {
    seq: fresh ? state.seq : 0,
    transcripts: Object.fromEntries(!fresh ? [] : nativeSources({
      titanId,
      state,
      card: TITAN_CARD,
    }).map(source => [
      source.path,
      {
        pos: statSync(
          source.path,
          { throwIfNoEntry: false },
        )?.size ?? 0,
        identity: '',
      },
    ])),
  }

  if (!saved) {
    saveCursor({
      titanId,
      cursor,
    })
  }

  const events = [
    ...scanEvents({
      titanId,
      after: cursor.seq,
      types: ['titan.message'],
    }),
  ]

  const batch = eventEntries({ events })
  let cursorAdvanced = events.length > 0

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

      if (held.pos !== read.end || held.identity !== read.identity) {
        cursorAdvanced = true
      }

      held.pos = read.end
      held.identity = read.identity
      cursor.transcripts[source.path] = held

      if (read.end >= read.size) {
        break
      }

      if (chunk === RUN_CHUNKS - 1) {
        more = true
      }
    }
  }

  if (batch.length) {
    await appendChat({
      titanId,
      entries: batch.sort((
        a,
        b,
      ) => a.at.localeCompare(b.at)),
    })
  }

  if (cursorAdvanced) {
    saveCursor({
      titanId,
      cursor,
    })
  }

  return more
}
