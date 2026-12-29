import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { filterSupportedEntries, fitConversation } from './conversation-fit.ts'
import { CARRIED_RECORD } from './conversation.ts'
import type { ConversationBlock, ConversationContent, ConversationEntry } from './conversation.ts'

type Item = Record<string, unknown>

function toolOutput({ blocks }: { blocks: ConversationContent[] }): string | Item[] {
  if (blocks.every(block => block.type === 'text')) {
    return blocks.map(block => block.text).join('\n')
  }

  return blocks.flatMap((block): Item[] => {
    if (block.type === 'text') {
      return [
        {
          type: 'input_text',
          text: block.text,
        },
      ]
    }

    return image({ block })
  })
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
    const content: Item[] = []

    if (entry.summary) {
      content.push({
        type: 'input_text',
        text: entry.summary,
      })
    }

    content.push(...(entry.extra ?? []).flatMap(block => image({ block })))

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
            output: toolOutput({ blocks: block.output }),
          },
        ]
      default:
        return []
    }
  })
}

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
  } = filterSupportedEntries({ context })
  const lines = fitConversation({
    context: carried,
    budget,
  }).flatMap(entry => items({ entry }))

  if (lines.length === 0) {
    return undefined
  }

  const stamp = new Date().toISOString()
  const day = stamp.slice(
    0,
    10,
  ).split('-')
  const rolloutTime = stamp.slice(
    0,
    19,
  ).replaceAll(
    ':',
    '-',
  )
  const path = join(
    folder,
    'sessions',
    ...day,
    `rollout-${rolloutTime}-${session}.jsonl`,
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
      ...CARRIED_RECORD,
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
