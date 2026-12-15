import { existsSync } from 'node:fs'
import type { ThreadEntry } from '#titan/transcripts-read.ts'
import { readBackfillState } from './backfill.ts'
import { chatLogPath, type ChatLine } from './log.ts'
import { expandChats, lineAtOrAfter, readChat } from './read.ts'

export function chatRowsReady({ titanId }: { titanId: string }): boolean {
  try {
    return existsSync(chatLogPath({ titanId }))
      && readBackfillState({ titanId }).committed !== undefined
  } catch (error) {
    if (error instanceof SyntaxError) {
      return false
    }

    throw error
  }
}

function rowOf({
  line,
  texts,
}: {
  line: ChatLine
  texts: Map<string, string>
}): ThreadEntry | undefined {
  if (line.kind !== 'agent' && line.kind !== 'tool') {
    return undefined
  }

  const text = line.full ? texts.get(line.full) ?? `${line.text} [full text unavailable]` : line.text
  const tool = line.kind === 'tool'
  const source = line.src

  if (!source) {
    // A line saved before lines kept their source shows its text and time, with no transcript position.
    const [
      , role = 'tool',
      detail = text,
    ] = /^(\w+): ([\s\S]*)$/.exec(text) ?? []

    return tool ? {
      id: line.id,
      kind: 'tool',
      role,
      text: detail,
      at: line.at,
    } : {
      id: line.id,
      kind: 'message',
      role: 'assistant',
      text,
      at: line.at,
    }
  }

  return {
    id: line.id,
    ...source,
    kind: tool ? 'tool' : 'message',
    text: tool && text.startsWith(`${source.role}: `) ? text.slice(source.role.length + 2) : text,
    at: line.at,
  }
}

export interface LogRows {
  found: {
    item: ThreadEntry
    line: number
  }[]
  older?: number
}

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

  for (;;) {
    const page = readChat({
      titanId,
      before: cursor,
      kinds: [
        'agent',
        'tool',
      ],
    })
    const texts = expandChats({
      titanId,
      pointers: page.lines.flatMap(line => line.src && line.full ? [line.full] : []),
    })
    const rows = page.lines.flatMap(line => {
      const item = rowOf({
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
    cursor = page.older

    if (!page.older || enough({ found: found.map(row => row.item) })) {
      return {
        found,
        older: page.older,
      }
    }
  }
}

export function newestLogSource({ titanId }: { titanId: string }) {
  const [line] = readChat({
    titanId,
    limit: 1,
    kinds: [
      'agent',
      'tool',
    ],
  }).lines

  return line?.src
}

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
    }),
    enough,
  })
}
