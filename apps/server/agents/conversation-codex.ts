import { contentParts } from './conversation.ts'
import type { ConversationBlock, ConversationContent, ConversationEntry, ConversationReader } from './conversation.ts'
import { blockText, transcriptString } from './transcript-content.ts'
import { object } from './transcript-usage.ts'

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s

function image({ value }: { value: Record<string, unknown> }): ConversationContent {
  const url = typeof value.image_url === 'string' ? value.image_url : undefined

  if (!url) {
    return {
      type: 'opaque',
      native: 'input_image',
    }
  }

  const data = DATA_URL.exec(url)

  if (data) {
    return {
      type: 'image',
      mediaType: data[1],
      data: data[2],
    }
  }

  return {
    type: 'image',
    url,
  }
}

function block({ raw }: { raw: unknown }): ConversationContent {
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

function blocks({ content }: { content: unknown }) {
  return contentParts({ content }).map(raw => block({ raw }))
}

function parsedInput({ text }: { text: unknown }): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : text
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return text
  }
}

function toolBlock({
  payload,
  role,
}: {
  payload: Record<string, unknown>
  role: 'assistant' | 'user'
}): ConversationBlock {
  const id = transcriptString({ value: payload.call_id })
  const native = String(payload.type)

  if (!id) {
    return {
      type: 'opaque',
      native,
    }
  }

  if (role === 'user') {
    return {
      type: 'tool_result',
      id,
      output: blocks({ content: payload.output }),
    }
  }

  const tool = transcriptString({ value: payload.name })

  if (!tool) {
    return {
      type: 'opaque',
      native,
    }
  }

  return {
    type: 'tool_call',
    id,
    tool,
    input: native === 'function_call' ? parsedInput({ text: payload.arguments }) : payload.input,
  }
}

function codexItem({
  payload,
  at,
}: {
  payload: Record<string, unknown>
  at?: string
}): ConversationEntry | undefined {
  switch (payload.type) {
    case 'message': {
      const role = payload.role === 'developer' ? 'system' : payload.role

      if (role !== 'user' && role !== 'assistant' && role !== 'system') {
        break
      }

      return {
        kind: 'message',
        role,
        id: transcriptString({ value: payload.id }),
        at,
        blocks: blocks({ content: payload.content }),
      }
    }
    case 'function_call':
    case 'custom_tool_call':
    case 'function_call_output':
    case 'custom_tool_call_output': {
      const role = payload.type.endsWith('_output') ? 'user' : 'assistant'

      return {
        kind: 'message',
        role,
        at,
        blocks: [
          toolBlock({
            payload,
            role,
          }),
        ],
      }
    }
    case 'reasoning':
    case 'additional_tools':
      return undefined
  }

  return {
    kind: 'unsupported',
    native: String(payload.type),
    at,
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
  const kept: ConversationEntry[] = []
  let encrypted = false

  for (const item of history) {
    const replacement = object({ value: item })

    if (replacement.type === 'compaction' && replacement.encrypted_content) {
      encrypted = true
      continue
    }

    const retained = codexItem({ payload: replacement })

    if (retained) {
      kept.push(retained)
    }
  }

  const compaction: ConversationEntry = {
    kind: 'compaction',
    at,
    kept,
  }

  if (!encrypted && typeof payload.message === 'string' && payload.message.trim() !== '') {
    compaction.summary = payload.message
  } else {
    compaction.opaque = true
  }

  return compaction
}
