import { statSync } from 'node:fs'
import { readTranscriptRecord } from '#agents/transcripts.ts'
import { readTranscript } from '#agents/transcript-read.ts'
import type { TranscriptRecord } from '#agents/provider.ts'
import { injectedInstructions } from '#chat/chat-messages.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { steeringMessages } from '#messages/inbox-notice.ts'
import type { Card } from '#tasks/model.ts'
import type { AgentRef } from './model.ts'
import { sessionId } from './session-attachments.ts'
import { taskPrompt } from './worker-brief.ts'

const FIRST_WINDOW_BYTES = 64 * 1024
const WINDOW_GROWTH = 4
// The agent and Othrys note the start of a turn one after the other.
const START_MARGIN_MS = 5000

const earlier = ({
  at,
  ms,
}: {
  at: string
  ms: number
}) => new Date(Date.parse(at) - ms).toISOString()

interface TurnSign {
  at: string
  kind: 'input' | 'activity'
}

function turnSign({
  record,
  provider,
}: {
  record: TranscriptRecord
  provider: string
}): TurnSign | undefined {
  const at = record.at ?? record.messages[0]?.at

  if (!at) {
    return undefined
  }

  if (record.role === 'assistant' || record.traces.length || record.calls.length || record.results.length) {
    return {
      at,
      kind: 'activity',
    }
  }

  const ownWords = record.role === 'user' && record.messages.some(message => !message.internal && !injectedInstructions({
    entry: {
      id: '',
      kind: 'message',
      role: 'user',
      text: message.text,
    },
    provider,
  }))

  return ownWords || record.folded ? {
    at,
    kind: 'input',
  } : undefined
}

// Reads back from the end, so a long turn costs one small read.
function newestSign({
  path,
  provider,
}: {
  path: string
  provider: string
}): TurnSign | undefined {
  const { size } = statSync(path)

  for (let bytes = FIRST_WINDOW_BYTES; ; bytes *= WINDOW_GROWTH) {
    const pos = Math.max(
      0,
      size - bytes,
    )
    const read = readTranscript({
      cursor: {
        source: path,
        identity: '',
        pos,
      },
    })

    if (!read) {
      throw new Error('The transcript could not be read')
    }

    const sign = read.lines.map(({ record }) => turnSign({
      record: readTranscriptRecord({ record }),
      provider,
    })).findLast(found => found !== undefined)

    if (sign || pos === 0) {
      return sign
    }
  }
}

// An agent can take a message and be stopped before it writes it down; it then comes back without it.
// Returns what Othrys delivered for the cut turn when the agent's transcript shows nothing of that turn.
export async function lostInput({
  titanId,
  card,
  agent,
  startedAt,
}: {
  titanId: string
  card: Card
  agent: AgentRef
  startedAt: string
}): Promise<string | undefined> {
  let sign: TurnSign | undefined

  try {
    sign = newestSign({
      path: agent.transcriptPath ?? '',
      provider: agent.provider,
    })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'turn.input-check',
      titanId,
      taskId: card.id,
      error,
    })

    return undefined
  }

  const turnBegan = earlier({
    at: startedAt,
    ms: START_MARGIN_MS,
  })

  if (sign && sign.at >= (sign.kind === 'input' ? turnBegan : startedAt)) {
    return undefined
  }

  const after = sign?.at ?? turnBegan
  const instructions = (card.steering ?? []).filter(({ ack }) => ack && ack.at > after
    && ack.claim.session === sessionId({ agent }))
  const replies = (card.replies ?? []).filter(reply => reply.text && reply.state === 'delivered'
    && reply.received !== undefined && reply.received > after
    && !instructions.some(message => message.id === reply.id || message.reply === reply.id))
  const lost = [
    ...(sign ? [] : [
      await taskPrompt({
        titanId,
        card,
      }),
    ]),
    ...replies.map(reply => [
      reply.text,
      reply.context,
    ].filter(Boolean).join('\n\n')),
    ...(instructions.length ? [
      steeringMessages({
        task: card.id,
        titanId,
        messages: instructions,
      }),
    ] : []),
  ]

  log({
    level: 'warn',
    operation: 'turn.input-lost',
    titanId,
    taskId: card.id,
    count: lost.length,
  })

  return lost.length ? lost.join('\n\n') : undefined
}
