import type { ConversationBlock, ConversationEntry, ConversationReader } from './conversation.ts'
import { blockText, transcriptString } from './transcript-content.ts'
import { object } from './transcript-usage.ts'

// Records that carry no context: sessions' bookkeeping, hook output and the like.
const CONTEXT_ATTACHMENTS = new Set([
  'hook_additional_context',
  'queued_command',
])

function image({ value }: { value: Record<string, unknown> }): ConversationBlock {
  const source = object({ value: value.source })

  return {
    type: 'image',
    ...(typeof source.media_type === 'string' ? { mediaType: source.media_type } : {}),
    ...(typeof source.data === 'string' ? { data: source.data } : {}),
    ...(typeof source.url === 'string' ? { url: source.url } : {}),
  }
}

function block({ raw }: { raw: unknown }): ConversationBlock | undefined {
  if (typeof raw === 'string') {
    return {
      type: 'text',
      text: raw,
    }
  }

  const value = object({ value: raw })

  switch (value.type) {
    // Hidden reasoning stays behind.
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
    case 'tool_use':
      return {
        type: 'tool_call',
        id: String(value.id),
        tool: String(value.name),
        input: value.input,
      }
    case 'tool_result': {
      const output = (Array.isArray(value.content) ? value.content : [value.content])
        .map(part => block({ raw: part }))
        .filter(part => part?.type === 'text' || part?.type === 'image')

      return {
        type: 'tool_result',
        id: String(value.tool_use_id),
        output,
        ...(value.is_error === true ? { error: true as const } : {}),
      }
    }
    default:
      return {
        type: 'opaque',
        native: String(value.type),
      }
  }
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

    if (!CONTEXT_ATTACHMENTS.has(String(attachment.type))) {
      return undefined
    }

    const text = attachment.type === 'queued_command' ? blockText({ value: attachment.prompt })
      : (Array.isArray(attachment.content) ? attachment.content : [attachment.content])
        .map(part => blockText({ value: part }))
        .join('\n')

    return {
      kind: 'message',
      role: 'user',
      at,
      meta: true,
      blocks: [
        {
          type: 'text',
          text,
        },
      ],
    }
  }

  if (entry.type !== 'user' && entry.type !== 'assistant') {
    return undefined
  }

  const message = object({ value: entry.message })
  const content = typeof message.content === 'string' ? [message.content] : message.content
  const blocks = (Array.isArray(content) ? content : [])
    .map(raw => block({ raw }))
    .filter(part => part !== undefined)

  if (entry.isCompactSummary === true) {
    return {
      kind: 'compaction',
      at,
      summary: blocks.map(part => part.type === 'text' ? part.text : '').join('\n'),
    }
  }

  return {
    kind: 'message',
    role: entry.type,
    id: transcriptString({ value: entry.type === 'assistant' ? message.id : undefined }),
    at,
    ...(entry.isMeta === true ? { meta: true as const } : {}),
    blocks,
  } satisfies ConversationEntry
}
