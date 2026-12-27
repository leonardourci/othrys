import { existsSync, statSync } from 'node:fs'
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
const AGENT_AND_OTHRYS_START_GAP_MS = 5000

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

function readBackUntil<Found>({
  path,
  find,
}: {
  path: string
  find({ records }: { records: TranscriptRecord[] }): Found | undefined
}): Found | undefined {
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

    const records = read.lines.map(({ record }) => readTranscriptRecord({ record }))
    const found = find({ records })

    if (found !== undefined || pos === 0) {
      return found
    }
  }
}

const newestSign = ({
  path,
  provider,
}: {
  path: string
  provider: string
}): TurnSign | undefined => readBackUntil({
  path,
  find: ({ records }) => records.map(record => turnSign({
    record,
    provider,
  })).findLast(sign => sign !== undefined),
})

interface SentText {
  text: string
  at: string
}

function timesOnLinesOfItsOwn({
  text,
  inside,
}: {
  text: string
  inside: string
}): number {
  const words = text.trim()
  let times = 0

  for (let at = inside.indexOf(words); at >= 0; at = inside.indexOf(
    words,
    at + words.length,
  )) {
    const end = at + words.length
    const startsLine = at === 0 || inside[at - 1] === '\n'
    const endsLine = end === inside.length || inside[end] === '\n'

    if (startsLine && endsLine) {
      times += 1
    }
  }

  return times
}

const inputsSince = ({
  path,
  since,
}: {
  path: string
  since: string
}): SentText[] => {
  let inputs: SentText[] = []
  readBackUntil({
    path,
    find: ({ records }) => {
      inputs = records.flatMap(({
        at,
        role,
        folded,
        messages,
      }) => [
        ...role === 'user' ? messages.map(message => ({
          at: at ?? message.at ?? '',
          text: message.text,
        })) : [],
        ...folded ? [
          {
            at: at ?? '',
            text: folded,
          },
        ] : [],
      ]).filter(input => input.at >= since)

      return records.some(({ at }) => at !== undefined && at < since) || undefined
    },
  })

  return inputs
}

// Which of these messages, in the order they were sent, the agent wrote down. Undefined when its transcript cannot tell.
// KEEP: Two messages can say the same, so each line in the transcript stands for one message only.
export function writtenDown({
  agent,
  sent,
  confirmed,
}: {
  agent: AgentRef
  sent: (SentText & { id: string })[]
  confirmed: SentText[]
}): ReadonlySet<string> | undefined {
  const [first] = sent

  if (!agent.transcriptPath || !first) {
    return undefined
  }

  if (!existsSync(agent.transcriptPath)) {
    return new Set()
  }

  try {
    const inputs = inputsSince({
      path: agent.transcriptPath,
      since: first.at,
    })
    const known = [...confirmed]
    const arrived = new Set<string>()

    for (const message of sent) {
      const times = ({ texts }: { texts: SentText[] }) => texts.filter(({ at }) => at >= message.at)
        .reduce(
          (
            sum,
            { text },
          ) => sum + timesOnLinesOfItsOwn({
            text: message.text,
            inside: text,
          }),
          0,
        )

      if (message.text.trim() && times({ texts: inputs }) > times({ texts: known })) {
        arrived.add(message.id)
        known.push(message)
      }
    }

    return arrived
  } catch (error) {
    log({
      level: 'warn',
      operation: 'message.reached-check',
      error,
    })

    return undefined
  }
}

// KEEP: Codex takes a message, runs its start hooks and only then writes it down; a stop in between loses it.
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
    ms: AGENT_AND_OTHRYS_START_GAP_MS,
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
        folder: agent.cwd,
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

  if (!lost.length) {
    return undefined
  }

  log({
    level: 'warn',
    operation: 'turn.input-lost',
    titanId,
    taskId: card.id,
    count: lost.length,
  })

  return lost.join('\n\n')
}
