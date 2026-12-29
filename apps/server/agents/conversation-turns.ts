import type { ConversationBlock, ConversationEntry } from './conversation.ts'

function turnsOf({ entries }: { entries: ConversationEntry[] }) {
  return entries.flatMap(entry => {
    if (entry.kind === 'unsupported') {
      return []
    }

    if (entry.kind === 'compaction') {
      const blocks: ConversationBlock[] = []

      if (entry.summary) {
        blocks.push({
          type: 'text',
          text: entry.summary,
        })
      }

      blocks.push(...(entry.extra ?? []))

      return blocks.length ? [
        {
          role: 'user' as const,
          blocks,
          summary: true,
          at: entry.at,
        },
      ] : []
    }

    return [
      {
        role: entry.role === 'assistant' ? 'assistant' as const : 'user' as const,
        blocks: entry.blocks,
        at: entry.at,
        summary: false,
      },
    ]
  })
}

export type ConversationTurn = ReturnType<typeof turnsOf>[number]

const onlyOf = ({
  blocks,
  type,
}: {
  blocks: ConversationBlock[]
  type: string
}) => blocks.every(block => block.type === type)

function groupParallelTools({ turns }: { turns: ConversationTurn[] }) {
  const merged: ConversationTurn[] = []

  for (const turn of turns) {
    const last = merged.at(-1)
    const type = turn.role === 'assistant' ? 'tool_call' : 'tool_result'

    if (last?.role === turn.role && onlyOf({
      blocks: turn.blocks,
      type,
    }) && onlyOf({
      blocks: last.blocks,
      type,
    })) {
      last.blocks.push(...turn.blocks)
    } else {
      merged.push(turn)
    }
  }

  return merged
}

// Alternating turns in which every tool call is answered by the turn right after it, as Claude Code and Pi require.
export function conversationTurns({ entries }: { entries: ConversationEntry[] }): {
  turns: ConversationTurn[]
  dropped: boolean
} {
  const merged = groupParallelTools({ turns: turnsOf({ entries }) })
  const misplaced = new Set<string>()

  for (const [
    index,
    turn,
  ] of merged.entries()) {
    const next = merged[index + 1]
    const answered = new Set(next?.role === 'user' ? next.blocks.flatMap(block => block.type === 'tool_result' ? [block.id] : []) : [])

    for (const block of turn.blocks) {
      if (block.type === 'tool_call' && !answered.has(block.id)) {
        misplaced.add(block.id)
      }
    }
  }

  return {
    dropped: misplaced.size > 0,
    turns: merged.map(turn => ({
      ...turn,
      blocks: turn.blocks.filter(block => (block.type !== 'tool_call' && block.type !== 'tool_result')
        || !misplaced.has(block.id)),
    })),
  }
}

export const SKIPPED_TOOLS = 'tool calls without an adjacent result'

export function toolArguments({ input }: { input: unknown }): object {
  return typeof input === 'object' && input !== null && !Array.isArray(input) ? input : { input }
}
