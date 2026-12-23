import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { filterSupportedEntries, fitConversation } from './conversation-fit.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'

type Message = Record<string, unknown> & { role: 'user' | 'assistant' }

const ENTRY_ID_BYTES = 4

const sessionFolder = ({ cwd }: { cwd: string }) => `--${cwd.replace(
  /^[/\\]/,
  '',
).replace(
  /[/\\:]/g,
  '-',
)}--`

function blockText({ block }: { block: ConversationBlock }): string | undefined {
  switch (block.type) {
    case 'text':
      return block.text
    case 'tool_call':
      return `[tool call ${block.tool}: ${JSON.stringify(block.input ?? {})}]`
    case 'tool_result':
      return `[tool result: ${block.output.map(part => part.type === 'text' ? part.text : `[${part.type}]`).join('\n')}]`
    default:
      return undefined
  }
}

function messages({ entry }: { entry: ConversationEntry }): Message[] {
  if (entry.kind === 'unsupported') {
    return []
  }

  if (entry.kind === 'compaction') {
    return entry.summary ? [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: entry.summary,
          },
        ],
      },
    ] : []
  }

  const text = entry.blocks.map(block => blockText({ block })).filter(part => part !== undefined)
    .join('\n\n')

  if (!text.trim()) {
    return []
  }

  const role = entry.role === 'assistant' ? 'assistant' : 'user'

  return [
    {
      role,
      content: [
        {
          type: 'text',
          text,
        },
      ],
      ...(role === 'assistant' ? {
        api: 'imported',
        provider: 'imported',
        model: 'imported',
        stopReason: 'stop',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: 0,
          },
        },
      } : {}),
    },
  ]
}

export function writePiSession({
  context,
  budget,
  cwd,
  folder,
  session = randomUUID(),
}: {
  context: ConversationEntry[]
  budget: number
  cwd: string
  folder: string
  session?: string
}) {
  const {
    entries: carried,
    skipped,
  } = filterSupportedEntries({ context })
  const carriedMessages = fitConversation({
    context: carried,
    budget,
  }).flatMap(entry => messages({ entry }))

  if (carriedMessages.length === 0) {
    return undefined
  }

  const stamp = new Date().toISOString()
  const path = join(
    folder,
    'sessions',
    sessionFolder({ cwd }),
    `${stamp.replaceAll(
      ':',
      '-',
    )}_${session}.jsonl`,
  )
  let parentId: string | null = null
  const entries = carriedMessages.map(message => {
    const id = randomBytes(ENTRY_ID_BYTES).toString('hex')
    const entry = {
      type: 'message',
      id,
      parentId,
      timestamp: stamp,
      message: {
        ...message,
        timestamp: Date.parse(stamp),
      },
    }
    parentId = id

    return entry
  })
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    `${[
      {
        type: 'session',
        version: 3,
        id: session,
        timestamp: stamp,
        cwd,
      },
      ...entries,
    ].map(line => JSON.stringify(line)).join('\n')}\n`,
  )

  return {
    session,
    path,
    skipped: [...skipped],
  }
}
