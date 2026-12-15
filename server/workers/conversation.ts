// The transferable context of a session, apart from the display projection in provider.ts:
// ordered blocks with full tool arguments and results, attachments and compaction boundaries.
// Hidden reasoning is left out on purpose.
type ConversationText = {
  type: 'text'
  text: string
}
type ConversationImage = {
  type: 'image'
  mediaType?: string
  // Base64 bytes, or a URL the provider can fetch.
  data?: string
  url?: string
}
export type ConversationBlock =
  | ConversationText
  | ConversationImage
  | {
    type: 'tool_call'
    id: string
    tool: string
    input: unknown
  }
  | {
    type: 'tool_result'
    id: string
    output: (ConversationText | ConversationImage)[]
    error?: true
  }
  // A block this reader cannot carry over; `native` names it, so a writer or a reviewer sees what was dropped.
  | {
    type: 'opaque'
    native: string
  }

type ConversationMessage = {
  kind: 'message'
  role: 'user' | 'assistant' | 'system'
  // The provider's own message id; records that share one are one message.
  id?: string
  at?: string
  // Injected by the harness, not typed by the owner or said by the agent.
  meta?: true
  blocks: ConversationBlock[]
}

type ConversationCompaction = {
  kind: 'compaction'
  at?: string
  // The harness summary, as plain text.
  summary?: string
  // The harness kept its summary encrypted, so only the provider itself can read it back.
  opaque?: true
  // What the harness kept beside the summary, when the record carries it.
  kept?: ConversationEntry[]
}

export type ConversationEntry = ConversationMessage | ConversationCompaction

export type Conversation = {
  entries: ConversationEntry[]
  // What the agent actually has in front of it: the last compaction, its kept entries, then everything after.
  context: ConversationEntry[]
  // Calls with no result and results with no call in `context`; a writer trims whole units, never half of one.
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

const blocksOf = ({ entry }: { entry: ConversationEntry }) =>
  entry.kind === 'message' ? entry.blocks : []

function unpairedIn({ context }: { context: ConversationEntry[] }) {
  const calls = new Set<string>()
  const results = new Set<string>()

  for (const block of context.flatMap(entry => blocksOf({ entry }))) {
    if (block.type === 'tool_call') {
      calls.add(block.id)
    } else if (block.type === 'tool_result') {
      results.add(block.id)
    }
  }

  return {
    calls: [...calls].filter(id => !results.has(id)),
    results: [...results].filter(id => !calls.has(id)),
  }
}

export function buildConversation({ entries: read }: {
  entries: ConversationEntry[]
}): Conversation {
  const entries: ConversationEntry[] = []

  for (const entry of read) {
    const last = entries.at(-1)

    if (entry.kind === 'message' && entry.id && last?.kind === 'message' && last.id === entry.id) {
      last.blocks.push(...entry.blocks)
    } else if (entry.kind === 'compaction' && last?.kind === 'compaction' && last.summary === undefined) {
      // Claude writes the boundary first and the summary as the next record.
      Object.assign(
        last,
        entry,
      )
    } else {
      entries.push(entry.kind === 'message' ? {
        ...entry,
        blocks: [...entry.blocks],
      } : entry)
    }
  }

  const start = entries.findLastIndex(entry => entry.kind === 'compaction')
  const compaction = entries[start]
  const context = start < 0 ? entries : [
    {
      ...compaction,
      kept: undefined,
    } as ConversationEntry,
    ...(compaction?.kind === 'compaction' ? compaction.kept ?? [] : []),
    ...entries.slice(start + 1),
  ]

  return {
    entries,
    context,
    unpaired: unpairedIn({ context }),
  }
}
