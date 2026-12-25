import { existsSync } from 'node:fs'
import type { ThreadEntry } from './transcripts-read.ts'
import { readBackfillState } from './log-backfill.ts'
import { chatDir, chatLogPath, type ChatKind, type ChatLine } from './log.ts'
import { expandChat, lineAtOrAfter, readChat } from './log-read.ts'

const TRANSCRIPT_KINDS: ChatKind[] = [
  'agent',
  'tool',
]

export function chatRowsReady({ titanId }: { titanId: string }): boolean {
  try {
    return existsSync(chatLogPath({ dir: chatDir({ titanId }) }))
      && readBackfillState({ titanId }).committed !== undefined
  } catch (error) {
    if (error instanceof SyntaxError) {
      return false
    }

    throw error
  }
}

function toolText({
  role,
  text,
}: {
  role: string
  text: string
}): string {
  return text.startsWith(`${role}: `) ? text.slice(role.length + 2) : text
}

export function readLogTool({
  titanId,
  entry,
}: {
  titanId: string
  entry: ThreadEntry
}): string {
  if (!entry.output) {
    return entry.text
  }

  return toolText({
    role: entry.role,
    text: expandChat({
      titanId,
      pointer: entry.output,
    }),
  })
}

export function chatRow({
  line,
}: {
  line: ChatLine
}): ThreadEntry {
  const text = line.text
  const tool = line.kind === 'tool'
  const source = line.src

  if (!source) {
    if (!tool) {
      const milestone = line.kind === 'milestone'
      const speaker = line.kind === 'owner' ? 'user' : 'assistant'

      return {
        id: line.id,
        reference: line.id,
        kind: milestone ? 'divider' : 'message',
        role: milestone ? 'Othrys' : speaker,
        text,
        at: line.at,
      }
    }

    const [
      , role = 'tool',
      detail = text,
    ] = /^([^:\s]+):(?: |$)([\s\S]*)$/.exec(text) ?? []

    return {
      id: line.id,
      kind: 'tool',
      output: line.full,
      summary: line.summary,
      role,
      text: detail,
      at: line.at,
    }
  }

  return {
    id: line.id,
    ...source,
    kind: tool ? 'tool' : 'message',
    output: tool ? line.full : undefined,
    summary: line.summary,
    text: tool ? toolText({
      role: source.role,
      text,
    }) : text,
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
      kinds: TRANSCRIPT_KINDS,
    })
    const rows = page.lines.map(line => ({
      item: chatRow({
        line,
      }),
      line: line.n,
    }))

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

export function newestChatLine({
  titanId,
  matches,
}: {
  titanId: string
  matches({ line }: { line: ChatLine }): boolean
}) {
  let before: number | undefined

  for (;;) {
    const page = readChat({
      titanId,
      before,
    })
    const line = page.lines.findLast(line => matches({ line }))

    if (line || page.older === undefined) {
      return line
    }

    before = page.older
  }
}

export function lineBeforeSource({
  titanId,
  session,
  offset,
  block = 0,
}: {
  titanId: string
  session: string
  offset: number
  block?: number
}): number | undefined {
  const line = newestChatLine({
    titanId,
    matches: ({ line }) => line.src?.session === session && (
      line.src.offset < offset
      || (line.src.offset === offset && (line.src.block ?? 0) <= block)
    ),
  })

  if (!line) {
    return undefined
  }

  const atCursor = line.src?.offset === offset && (line.src.block ?? 0) === block

  return atCursor ? line.n : line.n + 1
}

export function newestLogSource({ titanId }: { titanId: string }) {
  return newestChatLine({
    titanId,
    matches: ({ line }) => line.src !== undefined,
  })?.src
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
