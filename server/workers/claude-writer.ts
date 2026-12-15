import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { transcriptPath } from './claude.ts'
import { fitConversation } from './conversation-fit.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'

function apiBlock({ block }: { block: ConversationBlock }): Record<string, unknown> | [] {
  switch (block.type) {
    case 'text':
      return {
        type: 'text',
        text: block.text,
      }
    case 'image':
      return {
        type: 'image',
        source: block.data ? {
          type: 'base64',
          media_type: block.mediaType,
          data: block.data,
        } : {
          type: 'url',
          url: block.url,
        },
      }
    case 'tool_call':
      return {
        type: 'tool_use',
        id: block.id,
        name: block.tool,
        input: typeof block.input === 'object' && block.input !== null && !Array.isArray(block.input)
          ? block.input : { input: block.input },
      }
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: block.output.flatMap(part => apiBlock({ block: part })),
        is_error: block.error || undefined,
      }
    default:
      return []
  }
}

function claudeTurns({ entries }: { entries: ConversationEntry[] }) {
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

type ClaudeTurn = ReturnType<typeof claudeTurns>[number]

const onlyOf = ({
  blocks,
  type,
}: {
  blocks: ConversationBlock[]
  type: string
}) => blocks.every(block => block.type === type)

function groupParallelTools({ turns }: { turns: ClaudeTurn[] }) {
  const merged: ClaudeTurn[] = []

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

function keepAdjacentToolPairs({ turns }: { turns: ClaudeTurn[] }): {
  turns: ClaudeTurn[]
  dropped: boolean
} {
  const merged = groupParallelTools({ turns })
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

export function writeClaudeSession({
  context,
  budget,
  cwd,
  folder,
  session = randomUUID(),
}: {
  context: ConversationEntry[]
  budget: number
  cwd: string
  folder: string
  session?: string
}) {
  const path = transcriptPath({
    cwd,
    session,
    folder,
  })
  const skipped = new Set<string>()

  const supported = ({ block }: { block: ConversationBlock }) => {
    if (block.type !== 'opaque') {
      return true
    }

    skipped.add(block.native)

    return false
  }

  const transferable = context.flatMap((entry): ConversationEntry[] => {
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
  const fitted = fitConversation({
    context: transferable,
    budget,
  })
  let parent: string | null = null
  const grouped = keepAdjacentToolPairs({ turns: claudeTurns({ entries: fitted }) })

  if (grouped.dropped) {
    skipped.add('tool calls without an adjacent result')
  }

  const lines = grouped.turns.flatMap(turn => {
    const content = turn.blocks.flatMap<Record<string, unknown>>(block => apiBlock({ block }))

    if (content.length === 0) {
      return []
    }

    const uuid: string = randomUUID()
    const record = {
      parentUuid: parent,
      isSidechain: false,
      type: turn.role,
      uuid,
      timestamp: turn.at ?? new Date().toISOString(),
      sessionId: session,
      cwd,
      userType: 'external',
      isCompactSummary: turn.summary || undefined,
      message: turn.role === 'assistant' ? {
        id: `msg_${randomUUID().replaceAll(
          '-',
          '',
        )}`,
        type: 'message',
        role: 'assistant',
        content,
        stop_reason: content.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
      } : {
        role: 'user',
        content,
      },
    }
    parent = uuid

    return [JSON.stringify(record)]
  })

  if (lines.length === 0) {
    return undefined
  }

  mkdirSync(
    dirname(path),
    {
      recursive: true,
      mode: 0o700,
    },
  )
  writeFileSync(
    path,
    `${lines.join('\n')}\n`,
    {
      flag: 'wx',
      mode: 0o600,
    },
  )

  return {
    session,
    path,
    skipped: [...skipped],
  }
}
