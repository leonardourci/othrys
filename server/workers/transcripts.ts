import { readClaudeTranscript } from './claude.ts'
import { readCodexTranscript } from './codex.ts'
import { readClaudeConversation } from './conversation-claude.ts'
import { readCodexConversation } from './conversation-codex.ts'
import { buildConversation } from './conversation.ts'
import type { Conversation, ConversationEntry, ConversationReader } from './conversation.ts'
import type { TranscriptReader, TranscriptRecord } from './provider.ts'

const readers: TranscriptReader[] = [
  readCodexTranscript,
  readClaudeTranscript,
]

export function readTranscriptRecord({
  record,
  subagent = false,
  source,
}: Parameters<TranscriptReader>[0]): TranscriptRecord {
  for (const read of readers) {
    const parsed = read({
      record,
      subagent,
      source,
    })

    if (parsed) {
      return parsed
    }
  }

  // The same role a Claude record without a type gets; no reader matches it.
  return {
    role: 'undefined',
    messages: [],
    traces: [],
    calls: [],
    results: [],
    notes: [],
  }
}

const conversationReaders: ConversationReader[] = [
  readCodexConversation,
  readClaudeConversation,
]

// The whole session as transferable context; `records` are its transcript records in file order.
export function readConversation({
  records,
  subagent = false,
}: {
  records: unknown[]
  subagent?: boolean
}): Conversation {
  const entries: ConversationEntry[] = records.flatMap(record => {
    const entry = conversationReaders.map(read => read({
      record,
      subagent,
    })).find(Boolean)

    return entry ? [entry] : []
  })

  return buildConversation({ entries })
}
