import type { ConversationBlock, ConversationEntry } from './conversation.ts'

const CHARS_PER_TOKEN = 3

const blocksOf = ({ entry }: { entry: ConversationEntry }): ConversationBlock[] =>
  entry.kind === 'message' ? entry.blocks : []

const size = ({ entries }: { entries: ConversationEntry[] }) =>
  Math.ceil(JSON.stringify(entries).length / CHARS_PER_TOKEN)

function removeUnpairedTools({ entries }: { entries: ConversationEntry[] }): ConversationEntry[] {
  const calls = new Set<string>()
  const results = new Set<string>()

  for (const block of entries.flatMap(entry => blocksOf({ entry }))) {
    if (block.type === 'tool_call') {
      calls.add(block.id)
    } else if (block.type === 'tool_result') {
      results.add(block.id)
    }
  }

  return entries.flatMap((entry): ConversationEntry[] => {
    if (entry.kind !== 'message') {
      return [entry]
    }

    const blocks = entry.blocks.filter(block => block.type === 'tool_call' ? results.has(block.id)
      : block.type !== 'tool_result' || calls.has(block.id))

    return blocks.length ? [
      {
        ...entry,
        blocks,
      },
    ] : []
  })
}

export function fitConversation({
  context,
  budget,
}: {
  context: ConversationEntry[]
  budget: number
}): ConversationEntry[] {
  const summaries = context.filter(entry => entry.kind === 'compaction')
  const messages = context.filter(entry => entry.kind === 'message')
  let first = 0
  let last = messages.length
  let fitted: ConversationEntry[] = summaries

  while (first <= last) {
    const start = Math.floor((first + last) / 2)
    const entries = removeUnpairedTools({
      entries: [
        ...summaries,
        ...messages.slice(start),
      ],
    })

    if (size({ entries }) > budget) {
      first = start + 1
    } else {
      fitted = entries
      last = start - 1
    }
  }

  return fitted
}

// The entries a provider writer can carry: records and blocks it cannot read are left out and named.
export function carriable({ context }: { context: ConversationEntry[] }): {
  entries: ConversationEntry[]
  skipped: Set<string>
} {
  const skipped = new Set<string>()

  const supported = ({ block }: { block: ConversationBlock }) => {
    if (block.type !== 'opaque') {
      return true
    }

    skipped.add(block.native)

    return false
  }

  const entries = context.flatMap((entry): ConversationEntry[] => {
    if (entry.kind === 'unsupported') {
      skipped.add(entry.native)

      return []
    }

    const source = entry.kind === 'message' ? entry.blocks : entry.extra ?? []
    const blocks = source.filter(block => supported({ block })).map(block => {
      if (block.type !== 'tool_result') {
        return block
      }

      return {
        ...block,
        output: block.output.filter(part => supported({ block: part })),
      }
    })

    if (entry.kind === 'compaction') {
      const extra = blocks.flatMap(block => {
        if (block.type === 'image') {
          return [block]
        }

        skipped.add(block.type)

        return []
      })

      return [
        {
          ...entry,
          extra,
        },
      ]
    }

    return [
      {
        ...entry,
        blocks,
      },
    ]
  })

  return {
    entries,
    skipped,
  }
}
