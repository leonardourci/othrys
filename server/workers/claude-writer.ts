import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { transcriptPath } from './claude.ts'
import { fitConversation } from './conversation-fit.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'

const API_BLOCKS = new Set([
  'text',
  'image',
  'tool_call',
  'tool_result',
])

function apiBlock({ block }: { block: ConversationBlock }): Record<string, unknown> | undefined {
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
        input: block.input ?? {},
      }
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: block.output.map(part => apiBlock({ block: part })),
        ...(block.error ? { is_error: true } : {}),
      }
    default:
      return undefined
  }
}

// What Claude gets for an entry: a compaction becomes the summary as a user message, a system message a user message of its own.
function turns({ entries }: { entries: ConversationEntry[] }) {
  return entries.flatMap(entry => {
    if (entry.kind === 'unsupported') {
      return []
    }

    if (entry.kind === 'compaction') {
      const blocks: ConversationBlock[] = [
        ...entry.summary ? [
          {
            type: 'text' as const,
            text: entry.summary,
          },
        ] : [],
        ...(entry.extra ?? []).filter(block => block.type === 'image'),
      ]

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

// Writes a conversation as a Claude session transcript that `resume` accepts, and names what it could not carry.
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
  const fitted = fitConversation({
    context,
    budget,
  })
  const skipped = new Set<string>([
    ...context.flatMap(entry => entry.kind === 'unsupported' ? [entry.native] : []),
    ...context.flatMap(entry => entry.kind === 'message' ? entry.blocks : [])
      .flatMap(block => block.type === 'opaque' ? [block.native] : []),
  ])
  let parent: string | null = null
  const lines = turns({ entries: fitted }).flatMap(turn => {
    const content = turn.blocks.filter(block => API_BLOCKS.has(block.type))
      .map(block => apiBlock({ block }))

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
      ...turn.summary ? { isCompactSummary: true } : {},
      message: turn.role === 'assistant' ? {
        id: `msg_${randomUUID().replaceAll(
          '-',
          '',
        )}`,
        type: 'message',
        role: 'assistant',
        content,
        stop_reason: content.some(block => block?.type === 'tool_use') ? 'tool_use' : 'end_turn',
      } : {
        role: 'user',
        content,
      },
    }
    parent = uuid

    return [JSON.stringify(record)]
  })

  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  appendFileSync(
    path,
    `${lines.join('\n')}\n`,
  )

  return {
    session,
    path,
    skipped: [...skipped],
  }
}
