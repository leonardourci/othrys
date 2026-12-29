import { readCommandTranscript } from './agent-command.ts'
import { readAcpTranscript, acpConversationReader } from './acp-transcript.ts'
import { readClaudeTranscript } from './claude.ts'
import { readCodexTranscript } from './codex.ts'
import { readPiConversation, readPiTranscript } from './pi-transcript.ts'
import { readClaudeConversation } from './conversation-claude.ts'
import { readCodexConversation } from './conversation-codex.ts'
import { buildConversation, CARRIED_RECORD } from './conversation.ts'
import type { Conversation, ConversationEntry, ConversationReader } from './conversation.ts'
import type { TranscriptReader, TranscriptRecord } from './provider.ts'

const readers: TranscriptReader[] = [
  readAcpTranscript,
  readCommandTranscript,
  readPiTranscript,
  readCodexTranscript,
  readClaudeTranscript,
]

const isCarried = ({ record }: { record: unknown }) => typeof record === 'object' && record !== null
  && Object.keys(CARRIED_RECORD).every(mark => mark in record)

const nothingSaid = () => ({
  messages: [],
  traces: [],
  calls: [],
  results: [],
  notes: [],
})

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

    if (parsed && isCarried({ record })) {
      return {
        role: parsed.role,
        at: parsed.at,
        digest: parsed.digest,
        ...nothingSaid(),
      }
    }

    if (parsed) {
      return parsed
    }
  }

  // The same role a Claude record without a type gets; no reader matches it.
  return {
    role: 'undefined',
    ...nothingSaid(),
  }
}

const conversationReaders: ConversationReader[] = [
  readPiConversation,
  readCodexConversation,
  readClaudeConversation,
]

export function readConversation({
  records,
  subagent = false,
}: {
  records: unknown[]
  subagent?: boolean
}): Conversation {
  const entries: ConversationEntry[] = []
  const readers = [
    acpConversationReader({ records }),
    ...conversationReaders,
  ]

  for (const record of records) {
    for (const read of readers) {
      const entry = read({
        record,
        subagent,
      })

      if (entry) {
        entries.push(entry)
        break
      }
    }
  }

  return buildConversation({ entries })
}
