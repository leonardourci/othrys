import type { ConversationBlock, ConversationEntry, ConversationReader } from './conversation.ts'
import { blockText, transcriptString } from './transcript-content.ts'
import { object } from './transcript-usage.ts'

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s

function image({ value }: { value: Record<string, unknown> }): ConversationBlock {
  const url = typeof value.image_url === 'string' ? value.image_url : undefined
  const data = url ? DATA_URL.exec(url) : null

  if (data) {
    return {
      type: 'image',
      mediaType: data[1],
      data: data[2],
    }
  }

  return {
    type: 'image',
    ...(url ? { url } : {}),
  }
}

function block({ raw }: { raw: unknown }): ConversationBlock {
  const value = object({ value: raw })

  if (value.type === 'input_image') {
    return image({ value })
  }

  if (typeof raw === 'string' || [
    'input_text',
    'output_text',
    'text',
  ].includes(String(value.type))) {
    return {
      type: 'text',
      text: blockText({ value: raw }),
    }
  }

  return {
    type: 'opaque',
    native: String(value.type),
  }
}

function output({ value }: { value: unknown }) {
  return (Array.isArray(value) ? value : [value])
    .map(raw => block({ raw }))
    .filter(part => part.type === 'text' || part.type === 'image')
}

function parsedInput({ text }: { text: unknown }): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : text
  } catch {
    return text
  }
}

// One native item of a Codex conversation: a transcript record's payload, or an entry of a compaction's kept history.
function codexItem({
  payload,
  at,
}: {
  payload: Record<string, unknown>
  at?: string
}): ConversationEntry | undefined {
  const call = String(payload.call_id)

  switch (payload.type) {
    case 'message': {
      const role = payload.role === 'developer' ? 'system' : payload.role

      if (role !== 'user' && role !== 'assistant' && role !== 'system') {
        return undefined
      }

      return {
        kind: 'message',
        role,
        id: transcriptString({ value: payload.id }),
        at,
        blocks: (typeof payload.content === 'string' ? [payload.content] : Array.isArray(payload.content) ? payload.content : [])
          .map(raw => block({ raw })),
      }
    }
    case 'function_call':
    case 'custom_tool_call':
      return {
        kind: 'message',
        role: 'assistant',
        at,
        blocks: [
          {
            type: 'tool_call',
            id: call,
            tool: String(payload.name),
            input: parsedInput({ text: payload.type === 'function_call' ? payload.arguments : payload.input }),
          },
        ],
      }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return {
        kind: 'message',
        role: 'user',
        at,
        blocks: [
          {
            type: 'tool_result',
            id: call,
            output: output({ value: payload.output }),
          },
        ],
      }
    default:
      // Hidden reasoning, tool lists and bookkeeping carry nothing to move.
      return undefined
  }
}

export const readCodexConversation: ConversationReader = ({ record }) => {
  if (typeof record !== 'object' || record === null || !('payload' in record)) {
    return undefined
  }

  const entry = object({ value: record })
  const payload = object({ value: entry.payload })
  const at = typeof entry.timestamp === 'string' ? entry.timestamp : undefined

  if (entry.type === 'response_item') {
    return codexItem({
      payload,
      at,
    })
  }

  if (entry.type !== 'compacted') {
    return undefined
  }

  const history = Array.isArray(payload.replacement_history) ? payload.replacement_history : []
  const summary = typeof payload.message === 'string' && payload.message.trim() !== '' ? payload.message : undefined

  return {
    kind: 'compaction',
    at,
    ...(summary ? { summary } : { opaque: true as const }),
    kept: history
      .map(item => codexItem({ payload: object({ value: item }) }))
      .filter(item => item !== undefined),
  }
}
