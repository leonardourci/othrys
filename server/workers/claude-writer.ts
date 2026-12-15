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
        input: block.input ?? {},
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

      blocks.push(...(entry.extra ?? []).filter(block => block.type === 'image'))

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
  const skipped = new Set<string>()

  for (const entry of context) {
    if (entry.kind === 'unsupported') {
      skipped.add(entry.native)
      continue
    }

    const blocks = entry.kind === 'message' ? entry.blocks : entry.extra ?? []

    for (const block of blocks) {
      if (block.type === 'opaque') {
        skipped.add(block.native)
      } else if (block.type === 'tool_result') {
        for (const part of block.output) {
          if (part.type === 'opaque') {
            skipped.add(part.native)
          }
        }
      }
    }
  }

  let parent: string | null = null
  const lines = claudeTurns({ entries: fitted }).flatMap(turn => {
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
