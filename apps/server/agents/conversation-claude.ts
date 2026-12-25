import { contentParts } from './conversation.ts'
import type { ConversationBlock, ConversationContent, ConversationEntry, ConversationReader } from './conversation.ts'
import { blockText, transcriptString, writtenOnResume } from './transcript-content.ts'
import { object } from './transcript-usage.ts'

const BOOKKEEPING_ATTACHMENTS = new Set([
  'hook_success',
  'deferred_tools_record',
  'deferred_tools_delta',
  'mcp_instructions_delta',
  'silent_turn_reminder',
  'prompt_snapshot',
  'model',
  'credential_org',
])
const TEXT_ATTACHMENTS = new Set([
  'hook_additional_context',
  'queued_command',
])

function image({ value }: { value: Record<string, unknown> }): ConversationContent {
  const source = object({ value: value.source })
  const data = transcriptString({ value: source.data })
  const url = transcriptString({ value: source.url })

  if (!data && !url) {
    return {
      type: 'opaque',
      native: 'image',
    }
  }

  return {
    type: 'image',
    mediaType: transcriptString({ value: source.media_type }),
    data,
    url,
  }
}

function contentBlock({ raw }: { raw: unknown }): ConversationContent | undefined {
  if (typeof raw === 'string') {
    return {
      type: 'text',
      text: raw,
    }
  }

  const value = object({ value: raw })

  switch (value.type) {
    case 'thinking':
    case 'redacted_thinking':
      return undefined
    case 'text':
      return {
        type: 'text',
        text: blockText({ value }),
      }
    case 'image':
      return image({ value })
    default:
      return {
        type: 'opaque',
        native: String(value.type),
      }
  }
}

function block({ raw }: { raw: unknown }): ConversationBlock | undefined {
  const value = object({ value: raw })

  switch (value.type) {
    case 'tool_use':
      if (typeof value.id !== 'string' || !value.id || typeof value.name !== 'string' || !value.name) {
        return {
          type: 'opaque',
          native: value.type,
        }
      }

      return {
        type: 'tool_call',
        id: value.id,
        tool: value.name,
        input: value.input,
      }
    case 'tool_result': {
      if (typeof value.tool_use_id !== 'string' || !value.tool_use_id) {
        return {
          type: 'opaque',
          native: value.type,
        }
      }

      const output = contentParts({ content: value.content })
        .map(part => contentBlock({ raw: part }))
        .filter(part => part !== undefined)

      const result: ConversationBlock = {
        type: 'tool_result',
        id: value.tool_use_id,
        output,
      }

      if (value.is_error === true) {
        result.error = true
      }

      return result
    }
    default:
      return contentBlock({ raw })
  }
}

function messageBlocks({ content }: { content: unknown }) {
  return contentParts({ content })
    .map(raw => block({ raw }))
    .filter(part => part !== undefined)
}

export const readClaudeConversation: ConversationReader = ({
  record,
  subagent = false,
}) => {
  if (typeof record !== 'object' || record === null || 'payload' in record) {
    return undefined
  }

  const entry = object({ value: record })
  const at = typeof entry.timestamp === 'string' ? entry.timestamp : undefined

  if (entry.isSidechain === true && !subagent) {
    return undefined
  }

  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    return {
      kind: 'compaction',
      at,
    }
  }

  if (entry.type === 'attachment') {
    const attachment = object({ value: entry.attachment })

    if (BOOKKEEPING_ATTACHMENTS.has(String(attachment.type))) {
      return undefined
    }

    if (!TEXT_ATTACHMENTS.has(String(attachment.type))) {
      return {
        kind: 'unsupported',
        native: `attachment:${String(attachment.type)}`,
        at,
      }
    }

    const content = attachment.type === 'queued_command' ? attachment.prompt : attachment.content
    const blocks = messageBlocks({ content })

    if (blocks.length === 0) {
      return undefined
    }

    return {
      kind: 'message',
      role: 'user',
      at,
      meta: true,
      blocks,
    }
  }

  if ((entry.type !== 'user' && entry.type !== 'assistant') || writtenOnResume({ entry })) {
    return undefined
  }

  const message = object({ value: entry.message })
  const blocks = messageBlocks({ content: message.content })

  if (entry.isCompactSummary === true) {
    const text = blocks.filter(part => part.type === 'text')
    const extra = blocks.filter(part => part.type !== 'text')
    const compaction: ConversationEntry = {
      kind: 'compaction',
      at,
      summary: text.map(part => part.text).join('\n'),
    }

    if (extra.length > 0) {
      compaction.extra = extra
    }

    return compaction
  }

  if (blocks.length === 0) {
    return undefined
  }

  return {
    kind: 'message',
    role: entry.type,
    id: transcriptString({ value: entry.type === 'assistant' ? message.id : undefined }),
    at,
    meta: entry.isMeta === true ? true : undefined,
    blocks,
  }
}
