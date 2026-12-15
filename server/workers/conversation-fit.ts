import type { ConversationBlock, ConversationEntry } from './conversation.ts'

const CHARS_PER_TOKEN = 3

const blocksOf = ({ entry }: { entry: ConversationEntry }): ConversationBlock[] =>
  entry.kind === 'message' ? entry.blocks : []

const size = ({ entries }: { entries: ConversationEntry[] }) =>
  Math.ceil(JSON.stringify(entries).length / CHARS_PER_TOKEN)

// Drops every call without its result and every result without its call, so no unit is left half.
function paired({ entries }: { entries: ConversationEntry[] }): ConversationEntry[] {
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

// Keeps the compaction at the front and drops the oldest messages, with their tool calls and results, until the context fits the budget.
export function fitConversation({
  context,
  budget,
}: {
  context: ConversationEntry[]
  budget: number
}): ConversationEntry[] {
  let entries = paired({
    entries: context.filter(entry => entry.kind !== 'unsupported'),
  })

  while (size({ entries }) > budget) {
    const oldest = entries.findIndex(entry => entry.kind === 'message')

    if (oldest < 0) {
      break
    }

    entries = paired({
      entries: entries.filter((
        _,
        index,
      ) => index !== oldest),
    })
  }

  return entries
}
