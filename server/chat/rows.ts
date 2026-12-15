import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ThreadEntry } from '#titan/transcripts-read.ts'
import { BACKFILL_VERSION } from './backfill.ts'
import { chatDir, chatLogPath, type ChatLine } from './log.ts'
import { expandChat, expandChats, lineAtOrAfter, readChat } from './read.ts'

const LINES_PER_READ = 50

// Whether the log can stand in for the transcript: its history is in and its lines carry what a row needs.
export function chatRowsReady({ titanId }: { titanId: string }): boolean {
  const progress = join(
    chatDir({ titanId }),
    'backfill.json',
  )

  if (!existsSync(chatLogPath({ titanId })) || !existsSync(progress)) {
    return false
  }

  try {
    const {
      version,
      committed,
    } = JSON.parse(readFileSync(
      progress,
      'utf8',
    )) as {
      version: number
      committed?: unknown
    }

    return version === BACKFILL_VERSION && committed !== undefined
  } catch (error) {
    if (error instanceof SyntaxError) {
      return false
    }

    throw error
  }
}

function rowOf({
  titanId,
  line,
  texts,
}: {
  titanId: string
  line: ChatLine
  texts?: Map<string, string>
}): ThreadEntry | undefined {
  const src = line.src

  if (!src || (line.kind !== 'agent' && line.kind !== 'tool')) {
    return undefined
  }

  const text = line.full ? texts?.get(line.full) ?? expandChat({
    titanId,
    pointer: line.full,
  }) : line.text
  const tool = line.kind === 'tool'

  return {
    id: line.id,
    reference: src.reference,
    kind: tool ? 'tool' : 'message',
    role: src.role,
    text: tool && text.startsWith(`${src.role}: `) ? text.slice(src.role.length + 2) : text,
    at: line.at,
    session: src.session,
    offset: src.offset,
    ...src.block === undefined ? {} : { block: src.block },
    ...src.call === undefined ? {} : { call: src.call },
    ...src.final === undefined ? {} : { final: src.final },
  }
}

export interface LogRows {
  // Oldest first, each with the line it came from.
  found: {
    item: ThreadEntry
    line: number
  }[]
  // The line number the next older read stops before, when the log holds earlier rows.
  older?: number
}

// Rows of the log's agent and tool lines before a line, newest page first, until enough rows turn up or the log starts.
export function readLogRows({
  titanId,
  before,
  enough,
}: {
  titanId: string
  before?: number
  enough({ found }: { found: ThreadEntry[] }): boolean
}): LogRows {
  let found: LogRows['found'] = []
  let cursor = before
  let older: number | undefined

  for (;;) {
    const page = readChat({
      titanId,
      before: cursor,
      limit: LINES_PER_READ,
      kinds: [
        'agent',
        'tool',
      ],
    })
    const texts = expandChats({
      titanId,
      pointers: page.lines.flatMap(line => line.full ?? []),
    })
    const rows = page.lines.flatMap(line => {
      const item = rowOf({
        titanId,
        line,
        texts,
      })

      return item ? [
        {
          item,
          line: line.n,
        },
      ] : []
    })

    found = [
      ...rows,
      ...found,
    ]
    older = page.older
    cursor = page.older

    if (!page.older || enough({ found: found.map(row => row.item) })) {
      return {
        found,
        older,
      }
    }
  }
}

// The newest row the log holds, which says where the transcript is ahead of it.
export function newestLogRow({ titanId }: { titanId: string }): ThreadEntry | undefined {
  const [line] = readChat({
    titanId,
    limit: 1,
    kinds: [
      'agent',
      'tool',
    ],
  }).lines

  return line && rowOf({
    titanId,
    line,
  })
}

// The rows the log holds from before a moment, for history whose transcript is gone.
export function readLogRowsBefore({
  titanId,
  at,
  enough,
}: {
  titanId: string
  at?: string
  enough({ found }: { found: ThreadEntry[] }): boolean
}): LogRows {
  return readLogRows({
    titanId,
    before: at === undefined ? undefined : lineAtOrAfter({
      titanId,
      at,
    }) ?? Infinity,
    enough,
  })
}
