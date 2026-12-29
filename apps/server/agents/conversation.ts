// Marks a record copied from the previous agent's session, whose own transcript already shows it in the chat.
export const CARRIED_RECORD = { othrysCarried: true }

type ConversationText = {
  type: 'text'
  text: string
}
type ConversationImage = {
  type: 'image'
  mediaType?: string
  data?: string
  url?: string
}
export type ConversationContent =
  | ConversationText
  | ConversationImage
  | {
    type: 'opaque'
    native: string
  }

export type ConversationBlock =
  | ConversationContent
  | {
    type: 'tool_call'
    id: string
    tool: string
    input: unknown
  }
  | {
    type: 'tool_result'
    id: string
    output: ConversationContent[]
    error?: true
  }

type ConversationMessage = {
  kind: 'message'
  role: 'user' | 'assistant' | 'system'
  id?: string
  at?: string
  meta?: true
  blocks: ConversationBlock[]
}

type ConversationCompaction = {
  kind: 'compaction'
  at?: string
  summary?: string
  extra?: Exclude<ConversationBlock, ConversationText>[]
  opaque?: true
  kept?: ConversationEntry[]
}

type ConversationUnsupported = {
  kind: 'unsupported'
  native: string
  at?: string
}

export type ConversationEntry =
  | ConversationMessage
  | ConversationCompaction
  | ConversationUnsupported

export type Conversation = {
  entries: ConversationEntry[]
  context: ConversationEntry[]
  unpaired: {
    calls: string[]
    results: string[]
  }
}

export type ConversationReader = ({
  record,
  subagent,
}: {
  record: unknown
  subagent?: boolean
}) => ConversationEntry | undefined

export function contentParts({ content }: { content: unknown }): unknown[] {
  if (content === undefined || content === null) {
    return []
  }

  return Array.isArray(content) ? content : [content]
}

function unpairedIn({ context }: { context: ConversationEntry[] }) {
  const calls = new Set<string>()
  const results = new Set<string>()

  for (const entry of context) {
    if (entry.kind === 'unsupported') {
      continue
    }

    const blocks = entry.kind === 'message' ? entry.blocks : entry.extra ?? []

    for (const block of blocks) {
      if (block.type === 'tool_call') {
        calls.add(block.id)
      } else if (block.type === 'tool_result') {
        results.add(block.id)
      }
    }
  }

  return {
    calls: [...calls].filter(id => !results.has(id)),
    results: [...results].filter(id => !calls.has(id)),
  }
}

function effectiveContext({ entries }: { entries: ConversationEntry[] }): ConversationEntry[] {
  const start = entries.findLastIndex(entry => entry.kind === 'compaction')
  const compaction = entries[start]

  if (compaction?.kind !== 'compaction') {
    return entries
  }

  const {
    kept = [],
    ...boundary
  } = compaction

  return [
    boundary,
    ...kept,
    ...entries.slice(start + 1),
  ]
}

export function buildConversation({ entries: read }: {
  entries: ConversationEntry[]
}): Conversation {
  const entries: ConversationEntry[] = []
  let pendingBoundary: ConversationCompaction | undefined

  for (const entry of read) {
    if (entry.kind === 'compaction') {
      if (pendingBoundary && entry.summary !== undefined && !entry.kept) {
        pendingBoundary.summary = entry.summary
        pendingBoundary.extra = entry.extra
        pendingBoundary.at = pendingBoundary.at ?? entry.at
        pendingBoundary = undefined
        continue
      }

      const boundary = { ...entry }
      entries.push(boundary)
      pendingBoundary = undefined

      if (boundary.summary === undefined && !boundary.opaque && !boundary.kept) {
        pendingBoundary = boundary
      }

      continue
    }

    if (entry.kind === 'unsupported') {
      entries.push(entry)

      continue
    }

    if (!entry.meta) {
      pendingBoundary = undefined
    }

    const last = entries.at(-1)

    if (entry.id && last?.kind === 'message' && last.id === entry.id && last.role === entry.role) {
      last.blocks.push(...entry.blocks)
    } else {
      entries.push({
        ...entry,
        blocks: [...entry.blocks],
      })
    }
  }

  const context = effectiveContext({ entries })

  return {
    entries,
    context,
    unpaired: unpairedIn({ context }),
  }
}
