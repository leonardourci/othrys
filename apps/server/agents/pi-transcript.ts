import { createHash } from 'node:crypto'
import type { TranscriptRecord, TranscriptReader, TranscriptUsageReader } from './provider.ts'
import { blockText, injectedDigest, transcriptCall, transcriptString, transcriptText, transcriptTrace } from './transcript-content.ts'
import { count, object, taskContext, textContent } from './transcript-usage.ts'
import { contentParts } from './conversation.ts'
import type { ConversationBlock, ConversationReader } from './conversation.ts'

const REFUSED_LOGIN = /OAuth refresh failed for ([\w-]+):.*invalid_grant/s

export function piError({ error }: { error: string }): string {
  const provider = REFUSED_LOGIN.exec(error)?.[1]

  return provider
    ? `Pi's login to ${provider} expired. Sign in again with \`pi auth login ${provider}\` using this account's Pi config folder, or choose a working model to continue.`
    : error
}

export const piMessageId = ({ message }: { message: Record<string, unknown> }) =>
  `pi-message:${createHash('sha256').update(JSON.stringify(message))
    .digest('hex')}`

export const piEntry = ({ record }: { record: unknown }) => {
  const entry = object({ value: record })

  return entry.type === 'message' && typeof entry.id === 'string' && 'parentId' in entry && typeof entry.message === 'object'
    ? entry : undefined
}

export const readPiTranscript: TranscriptReader = ({ record }) => {
  const native = object({ value: record })

  const savedContext = native.type === 'custom' && native.customType === 'othrys-context'
    ? object({ value: native.data }).text : undefined

  if (typeof savedContext === 'string') {
    return {
      role: 'custom',
      at: transcriptString({ value: native.timestamp }),
      digest: injectedDigest({ text: savedContext }),
      messages: [],
      traces: [],
      calls: [],
      results: [],
      notes: [],
    }
  }

  if (native.type === 'compaction') {
    return {
      role: 'system',
      contextReset: true,
      messages: [],
      traces: [],
      calls: [],
      results: [],
      notes: [],
    }
  }

  const settings: Record<string, string> = {}

  if (native.type === 'model_change' && typeof native.provider === 'string' && typeof native.modelId === 'string') {
    settings.model = `${native.provider}/${native.modelId}`
  }

  if (native.type === 'thinking_level_change' && typeof native.thinkingLevel === 'string') {
    settings.effort = native.thinkingLevel
  }

  if (Object.keys(settings).length) {
    return {
      role: 'system',
      at: transcriptString({ value: native.timestamp }),
      settings,
      messages: [],
      traces: [],
      calls: [],
      results: [],
      notes: [],
    }
  }

  const entry = piEntry({ record })

  if (!entry) {
    return undefined
  }

  const message = object({ value: entry.message })
  const role = String(message.role)
  const at = transcriptString({ value: entry.timestamp })
  const parsed: TranscriptRecord = {
    role: role === 'toolResult' ? 'user' : role,
    at,
    messages: [],
    traces: [],
    calls: [],
    results: [],
    notes: [],
  }
  const blocks = contentParts({ content: message.content })

  if (role === 'user') {
    parsed.activity = 'working'
    parsed.digest = injectedDigest({ text: textContent({ value: message.content }) })
    parsed.messages = transcriptText({
      id: String(entry.id),
      at,
      texts: blocks.map((
        raw,
        index,
      ) => ({
        text: blockText({ value: raw }),
        block: index,
      })),
    })
  }

  if (role === 'assistant') {
    const calls = blocks.map(raw => object({ value: raw })).filter(block => block.type === 'toolCall')

    if (calls.length === 0 && message.stopReason !== 'toolUse') {
      parsed.activity = 'finished'
      parsed.final = true
    }

    if (message.stopReason === 'aborted') {
      parsed.interrupted = true
    }

    parsed.messages = transcriptText({
      id: String(entry.id),
      messageId: message.api === 'imported' ? String(entry.id) : piMessageId({ message }),
      at,
      texts: blocks.map((
        raw,
        index,
      ) => object({ value: raw }).type === 'text' ? {
        text: blockText({ value: raw }),
        block: index,
      } : {
        text: '',
        hidden: true,
        block: index,
      }),
    })

    if (message.stopReason === 'error' && typeof message.errorMessage === 'string') {
      parsed.messages.push(...transcriptText({
        id: String(entry.id),
        messageId: message.api === 'imported' ? String(entry.id) : piMessageId({ message }),
        at,
        texts: [
          {
            text: piError({ error: message.errorMessage }),
            block: blocks.length,
          },
        ],
      }))
    }

    blocks.forEach((
      raw,
      index,
    ) => {
      const block = object({ value: raw })

      if (block.type === 'thinking') {
        parsed.traces.push(transcriptTrace({
          id: `${String(entry.id)}:${index}`,
          index,
          kind: 'thinking',
          name: 'thinking',
          detail: block.thinking,
          call: undefined,
        }))
      }

      if (block.type === 'toolCall' && typeof block.id === 'string') {
        parsed.traces.push(transcriptTrace({
          id: `${block.id}:call`,
          index,
          kind: 'tool',
          name: block.name,
          detail: block.arguments,
          call: block.id,
        }))
        parsed.calls.push(transcriptCall({
          id: block.id,
          tool: block.name,
          input: object({ value: block.arguments }),
        }))
      }
    })
  }

  if (role === 'toolResult' && typeof message.toolCallId === 'string') {
    parsed.traces.push(transcriptTrace({
      id: `${message.toolCallId}:result`,
      index: 0,
      kind: 'tool',
      name: message.toolName,
      detail: textContent({ value: message.content }),
      call: message.toolCallId,
    }))
    parsed.results.push(message.toolCallId)
  }

  return parsed
}

export function readPiUsage({
  reader,
  value,
}: {
  reader: TranscriptUsageReader
  value: unknown
}): void {
  const entry = piEntry({ record: value })

  if (!entry) {
    return
  }

  const message = object({ value: entry.message })

  if (message.role === 'user') {
    reader.tasks = taskContext({ text: textContent({ value: message.content }) })

    return
  }

  if (message.role !== 'assistant') {
    return
  }

  const usage = object({ value: message.usage })
  const tokens = count({ value: usage.totalTokens })

  if (!tokens) {
    return
  }

  reader.current.used = tokens
  const cost = object({ value: usage.cost })

  if (typeof cost.total === 'number') {
    reader.current.cost = (reader.current.cost ?? 0) + cost.total
  }

  reader.rows.push({
    at: transcriptString({ value: entry.timestamp }),
    tokens: count({ value: usage.input }) + count({ value: usage.output }),
    tasks: [...reader.tasks],
  })
}

export const readPiConversation: ConversationReader = ({ record }) => {
  const entry = piEntry({ record })

  if (!entry) {
    return undefined
  }

  const message = object({ value: entry.message })
  const at = transcriptString({ value: entry.timestamp })
  const id = String(entry.id)

  if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
    return {
      kind: 'message',
      role: 'user',
      id,
      at,
      blocks: [
        {
          type: 'tool_result',
          id: message.toolCallId,
          output: [
            {
              type: 'text',
              text: textContent({ value: message.content }),
            },
          ],
          ...(message.isError === true ? { error: true as const } : {}),
        },
      ],
    }
  }

  if (message.role !== 'user' && message.role !== 'assistant') {
    return undefined
  }

  const blocks: ConversationBlock[] = contentParts({ content: message.content }).map(raw => {
    const block = object({ value: raw })

    if (typeof raw === 'string' || block.type === 'text') {
      return {
        type: 'text',
        text: blockText({ value: raw }),
      }
    }

    if (block.type === 'image' && typeof block.data === 'string') {
      return {
        type: 'image',
        data: block.data,
        ...(typeof block.mimeType === 'string' ? { mediaType: block.mimeType } : {}),
      }
    }

    if (block.type === 'toolCall' && typeof block.id === 'string') {
      return {
        type: 'tool_call',
        id: block.id,
        tool: String(block.name),
        input: block.arguments,
      }
    }

    return {
      type: 'opaque',
      native: String(block.type),
    }
  })

  return {
    kind: 'message',
    role: message.role,
    id,
    at,
    blocks,
  }
}
