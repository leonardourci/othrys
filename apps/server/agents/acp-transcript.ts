import { appendFileSync } from 'node:fs'
import type { ToolCall } from '@agentclientprotocol/sdk'
import type { TranscriptReader, TranscriptRecord, TranscriptUsageReader, UsageReading } from './provider.ts'
import { object } from './transcript-usage.ts'
import { transcriptText } from './transcript-content.ts'
import { readTranscript } from './transcript-read.ts'
import type { ConversationReader, ConversationBlock } from './conversation.ts'

const HISTORY_CHARS = 24_000
const CHUNK_BYTES = 256 * 1024

export function acpTranscript({ path }: { path: string }) {
  const cursor = {
    source: path,
    identity: '',
    pos: 0,
  }
  let nativeId: string | undefined
  const messages = new Map<string, string>()
  let historyChars = 0

  for (let batch = readTranscript({
    cursor,
    maxBytes: CHUNK_BYTES,
  }); batch && batch.end > cursor.pos; batch = readTranscript({
      cursor,
      maxBytes: CHUNK_BYTES,
    })) {
    cursor.pos = batch.end
    cursor.identity = batch.identity

    for (const { record } of batch.lines) {
      const row = object({ value: record })

      if (row.othrysAcp === 1 && typeof row.nativeId === 'string') {
        nativeId = row.nativeId
      }

      const entry = acpRecord({ record })

      for (const message of entry?.messages ?? []) {
        if (message.id) {
          historyChars -= messages.get(message.id)?.length ?? 0
          const text = `${entry!.role}: ${message.text}`.slice(-HISTORY_CHARS)
          messages.set(
            message.id,
            text,
          )
          historyChars += text.length
        }
      }

      while (messages.size > 1 && historyChars > HISTORY_CHARS) {
        const first = messages.keys().next().value!
        historyChars -= messages.get(first)!.length
        messages.delete(first)
      }
    }
  }

  const append = ({ entry }: { entry: Record<string, unknown> }) => appendFileSync(
    path,
    `${JSON.stringify({
      othrysAcp: 1,
      ...entry,
    })}\n`,
  )

  return {
    nativeId,
    history: [...messages.values()].join('\n').slice(-HISTORY_CHARS),
    session({ nativeId }: { nativeId: string }) {
      append({ entry: { nativeId } })
    },
    record({
      record,
      nativeTool,
    }: {
      record: TranscriptRecord
      nativeTool?: ToolCall
    }) {
      append({
        entry: {
          record,
          nativeTool,
        },
      })
    },
    usage({ usage }: { usage: UsageReading }) {
      append({ entry: { usage } })
    },
  }
}

const acpRecord: TranscriptReader = ({ record }) => {
  const entry = object({ value: record })

  if (entry.othrysAcp !== 1 || !entry.record) {
    return undefined
  }

  return entry.record as TranscriptRecord
}

export const readAcpTranscript: TranscriptReader = ({ record }) => {
  const entry = acpRecord({ record })

  if (!entry) {
    return undefined
  }

  return {
    ...entry,
    messages: entry.messages.flatMap(message => transcriptText({
      id: message.id,
      messageId: message.messageId,
      at: message.at ?? entry.at,
      texts: [
        {
          text: message.text,
          block: message.block,
          hidden: message.internal,
        },
      ],
    })),
  }
}

export function readAcpUsage({
  reader,
  value,
}: {
  reader: TranscriptUsageReader
  value: unknown
}): void {
  const entry = object({ value })

  if (entry.othrysAcp === 1 && entry.usage) {
    Object.assign(
      reader.current,
      entry.usage,
    )
  }
}

export function acpConversationReader({ records }: { records: unknown[] }): ConversationReader {
  const tools = new Map<string, ToolCall>()

  for (const record of records) {
    const stored = object({ value: record })
    const entry = acpRecord({ record })
    const id = entry?.traces.find(trace => trace.call)?.call

    if (id && stored.nativeTool) {
      tools.set(
        id,
        stored.nativeTool as ToolCall,
      )
    }
  }

  return ({ record }) => {
    const entry = acpRecord({ record })

    if (!entry || ![
      'user',
      'assistant',
      'system',
    ].includes(entry.role)) {
      return undefined
    }

    const blocks: ConversationBlock[] = entry.messages.map(message => ({
      type: 'text',
      text: message.text,
    }))

    for (const call of entry.calls) {
      const nativeTool = tools.get(call.id)
      blocks.push({
        type: 'tool_call',
        id: call.id,
        tool: call.tool,
        input: nativeTool?.rawInput ?? { description: call.description },
      })
    }

    for (const id of entry.results) {
      const nativeTool = tools.get(id)
      const output = nativeTool?.content?.flatMap(content => content.type === 'content' && content.content.type === 'text'
        ? [
          {
            type: 'text' as const,
            text: content.content.text,
          },
        ]
        : []) ?? []
      blocks.push({
        type: 'tool_result',
        id,
        output,
      })
    }

    return {
      kind: 'message',
      role: entry.results.length ? 'user' : entry.role as 'user' | 'assistant' | 'system',
      id: entry.inputUuid ?? entry.messages[0]?.id,
      at: entry.at,
      blocks,
    }
  }
}
