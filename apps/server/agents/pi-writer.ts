import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { filterSupportedEntries, fitConversation } from './conversation-fit.ts'
import { CARRIED_RECORD } from './conversation.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'
import { conversationTurns, SKIPPED_TOOLS, toolArguments } from './conversation-turns.ts'

type Message = Record<string, unknown> & { role: 'user' | 'assistant' | 'toolResult' }

const ENTRY_ID_BYTES = 4

const sessionFolder = ({ cwd }: { cwd: string }) => `--${cwd.replace(
  /^[/\\]/,
  '',
).replace(
  /[/\\:]/g,
  '-',
)}--`

const TOOL_NAME_LENGTH = 64

// Every model provider behind Pi takes these characters in a tool's name.
const toolName = ({ tool }: { tool: string }) => tool.replace(
  /[^\w-]/g,
  '_',
).slice(
  0,
  TOOL_NAME_LENGTH,
)

const NO_USAGE = {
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
}

function contentOf({
  blocks,
  skipped,
}: {
  blocks: ConversationBlock[]
  skipped: Set<string>
}): Record<string, unknown>[] {
  return blocks.flatMap((block): Record<string, unknown>[] => {
    if (block.type === 'text') {
      return block.text.trim() ? [
        {
          type: 'text',
          text: block.text,
        },
      ] : []
    }

    if (block.type !== 'image') {
      return []
    }

    // Pi keeps an image's bytes, never its address.
    if (!block.data) {
      skipped.add('linked images')

      return []
    }

    return [
      {
        type: 'image',
        data: block.data,
        mimeType: block.mediaType,
      },
    ]
  })
}

function assistantMessage({
  blocks,
  skipped,
}: {
  blocks: ConversationBlock[]
  skipped: Set<string>
}): Message[] {
  const calls = blocks.flatMap(block => block.type === 'tool_call' ? [
    {
      type: 'toolCall',
      id: block.id,
      name: toolName({ tool: block.tool }),
      arguments: toolArguments({ input: block.input }),
    },
  ] : [])
  const content = [
    ...contentOf({
      blocks: blocks.filter(block => block.type === 'text'),
      skipped,
    }),
    ...calls,
  ]

  return content.length ? [
    {
      role: 'assistant',
      content,
      api: 'imported',
      provider: 'imported',
      model: 'imported',
      stopReason: calls.length ? 'toolUse' : 'stop',
      usage: NO_USAGE,
    },
  ] : []
}

function userMessages({
  blocks,
  tools,
  skipped,
}: {
  blocks: ConversationBlock[]
  tools: Map<string, string>
  skipped: Set<string>
}): Message[] {
  const results = blocks.flatMap((block): Message[] => block.type === 'tool_result' ? [
    {
      role: 'toolResult',
      toolCallId: block.id,
      toolName: tools.get(block.id),
      content: contentOf({
        blocks: block.output,
        skipped,
      }),
      isError: block.error === true,
    },
  ] : [])
  const content = contentOf({
    blocks,
    skipped,
  })

  return content.length ? [
    ...results,
    {
      role: 'user',
      content,
    },
  ] : results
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
  const {
    turns,
    dropped,
  } = conversationTurns({
    entries: fitConversation({
      context: carried,
      budget,
    }),
  })

  if (dropped) {
    skipped.add(SKIPPED_TOOLS)
  }

  const tools = new Map(turns.flatMap(turn => turn.blocks)
    .flatMap(block => block.type === 'tool_call' ? [
      [
        block.id,
        toolName({ tool: block.tool }),
      ] as const,
    ] : []))
  const stamp = new Date().toISOString()
  const carriedMessages = turns.flatMap(({
    role,
    blocks,
    at = stamp,
  }) => {
    const messages = role === 'assistant' ? assistantMessage({
      blocks,
      skipped,
    }) : userMessages({
      blocks,
      tools,
      skipped,
    })

    return messages.map(message => ({
      message,
      at,
    }))
  })

  if (carriedMessages.length === 0) {
    return undefined
  }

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
  const entries = carriedMessages.map(({
    message,
    at,
  }) => {
    const id = randomBytes(ENTRY_ID_BYTES).toString('hex')
    const entry = {
      ...CARRIED_RECORD,
      type: 'message',
      id,
      parentId,
      timestamp: at,
      message: {
        ...message,
        timestamp: Date.parse(at),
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
