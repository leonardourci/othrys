import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { queueSpend } from '#accounts/usage.service.ts'
import { transcriptPath } from '#agents/claude.ts'
import type { AgentSession } from './agents.ts'

const clockPast = ({ time }: { time: number }) => new Promise(resolve => setTimeout(
  resolve,
  time - Date.now() + 1,
))

export async function appendRecords({
  session,
  records,
}: {
  session: AgentSession
  records: {
    type: 'assistant' | 'user'
    content: unknown
    fields?: Record<string, unknown>
    message?: Record<string, unknown>
  }[]
}) {
  const start = Date.now()
  const lines = records.map((
    record,
    index,
  ) => JSON.stringify({
    type: record.type,
    uuid: randomUUID(),
    timestamp: new Date(start + index + 1).toISOString(),
    message: {
      id: `msg_${randomUUID()}`,
      role: record.type,
      content: record.content,
      ...record.message,
    },
    ...record.fields,
  }))
  appendFileSync(
    transcriptPath({
      cwd: session.cwd,
      session: session.id,
      folder: session.env.CLAUDE_CONFIG_DIR,
    }),
    `${lines.join('\n')}\n`,
  )
  await clockPast({ time: start + records.length })
}

export async function appendToolCalls({
  session,
  tools,
}: {
  session: AgentSession
  tools: number
}) {
  await appendRecords({
    session,
    records: Array.from({ length: tools }).flatMap((
      _,
      tool,
    ) => [
      {
        type: 'assistant' as const,
        content: [
          {
            type: 'tool_use',
            id: `toolu_${tool}`,
            name: 'Bash',
            input: { command: `echo ${tool}` },
          },
        ],
      },
      {
        type: 'user' as const,
        content: [
          {
            type: 'tool_result',
            tool_use_id: `toolu_${tool}`,
            content: 'ok',
          },
        ],
      },
    ]),
  })
}

type SpendJob = Parameters<typeof queueSpend>[0]['jobs'][number]

// Hands the spend ledger a session of its own with these transcript records.
export function queueTranscript({
  records,
  ...job
}: Partial<SpendJob> & {
  titan: string
  records: unknown[]
}): string {
  const transcript = join(
    mkdtempSync(join(
      tmpdir(),
      'ledger-transcript-',
    )),
    'session.jsonl',
  )
  writeFileSync(
    transcript,
    records.map(record => `${JSON.stringify(record)}\n`).join(''),
  )
  queueSpend({
    jobs: [
      {
        session: transcript,
        provider: 'claude-code',
        transcriptPath: transcript,
        ...job,
      },
    ],
  })

  return transcript
}

export const outputTokens = ({ output }: { output: number }) => ({
  type: 'assistant',
  timestamp: new Date().toISOString(),
  message: {
    id: `msg_${randomUUID()}`,
    model: 'claude-test',
    role: 'assistant',
    content: [],
    usage: { output_tokens: output },
  },
})
