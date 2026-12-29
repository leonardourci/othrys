import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { transcriptPath } from './claude.ts'
import { filterSupportedEntries, fitConversation } from './conversation-fit.ts'
import { CARRIED_RECORD } from './conversation.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'
import { pairedConversationTurns, SKIPPED_TOOLS, toolArguments } from './conversation-turns.ts'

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
        input: toolArguments({ input: block.input }),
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
  const {
    entries: transferable,
    skipped,
  } = filterSupportedEntries({ context })
  const fitted = fitConversation({
    context: transferable,
    budget,
  })
  let parent: string | null = null
  const grouped = pairedConversationTurns({ entries: fitted })

  if (grouped.dropped) {
    skipped.add(SKIPPED_TOOLS)
  }

  const lines = grouped.turns.flatMap(turn => {
    const content = turn.blocks.flatMap<Record<string, unknown>>(block => apiBlock({ block }))

    if (content.length === 0) {
      return []
    }

    const uuid: string = randomUUID()
    const record = {
      ...CARRIED_RECORD,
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
