import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { carriable, fitConversation } from './conversation-fit.ts'
import type { ConversationBlock, ConversationEntry } from './conversation.ts'

type Item = Record<string, unknown>

function text({ blocks }: { blocks: ConversationBlock[] }): string {
  return blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function image({ block }: { block: ConversationBlock }): Item[] {
  if (block.type !== 'image') {
    return []
  }

  return [
    {
      type: 'input_image',
      image_url: block.data ? `data:${block.mediaType};base64,${block.data}` : block.url,
    },
  ]
}

function items({ entry }: { entry: ConversationEntry }): Item[] {
  if (entry.kind === 'unsupported') {
    return []
  }

  if (entry.kind === 'compaction') {
    const content = [
      ...entry.summary ? [
        {
          type: 'input_text',
          text: entry.summary,
        },
      ] : [],
      ...(entry.extra ?? []).flatMap(block => image({ block })),
    ]

    return content.length ? [
      {
        type: 'message',
        role: 'user',
        content,
      },
    ] : []
  }

  return entry.blocks.flatMap((block): Item[] => {
    switch (block.type) {
      case 'text':
        return [
          {
            type: 'message',
            role: entry.role === 'system' ? 'developer' : entry.role,
            content: [
              {
                type: entry.role === 'assistant' ? 'output_text' : 'input_text',
                text: block.text,
              },
            ],
          },
        ]
      case 'image':
        return [
          {
            type: 'message',
            role: 'user',
            content: image({ block }),
          },
        ]
      case 'tool_call':
        return [
          {
            type: 'function_call',
            call_id: block.id,
            name: block.tool,
            arguments: JSON.stringify(block.input ?? {}),
          },
        ]
      case 'tool_result':
        return [
          {
            type: 'function_call_output',
            call_id: block.id,
            output: text({ blocks: block.output }),
          },
        ]
      default:
        return []
    }
  })
}

// Writes a conversation as a Codex rollout that `thread/resume` finds under the account's home, and names what it could not carry.
export function writeCodexSession({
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
  } = carriable({ context })
  const lines = fitConversation({
    context: carried,
    budget,
  }).flatMap(entry => items({ entry }))

  if (lines.length === 0) {
    return undefined
  }

  const now = new Date()
  const stamp = now.toISOString()
  const day = stamp.slice(
    0,
    10,
  ).split('-')
  const path = join(
    folder,
    'sessions',
    ...day,
    `rollout-${stamp.slice(
      0,
      19,
    ).replaceAll(
      ':',
      '-',
    )}-${session}.jsonl`,
  )
  const records = [
    {
      type: 'session_meta',
      payload: {
        id: session,
        session_id: session,
        timestamp: stamp,
        cwd,
        originator: 'othrys',
        cli_version: '0.0.0',
        source: 'exec',
        model_provider: 'openai',
      },
    },
    ...lines.map(payload => ({
      type: 'response_item',
      payload,
    })),
  ].map(record => JSON.stringify({
    timestamp: stamp,
    ...record,
  }))

  mkdirSync(
    dirname(path),
    {
      recursive: true,
      mode: 0o700,
    },
  )
  writeFileSync(
    path,
    `${records.join('\n')}\n`,
    {
      flag: 'wx',
      mode: 0o600,
    },
  )

  return {
    session,
    path,
    skipped: [...skipped],
  }
}
