import { existsSync, readFileSync } from 'node:fs'
import { writeClaudeSession } from './claude-writer.ts'
import { readConversation } from './transcripts.ts'
import type { AgentRef } from './model.ts'

// Estimated tokens of context a new Claude session is given; the harness compacts from there.
const CLAUDE_CONTEXT_BUDGET = 150_000

export type CarriedSession =
  | {
    carried: true
    session: string
    path: string
    skipped: string[]
  }
  | {
    carried: false
    reason: string
  }

// Moves the context of the previous agent's session into a new Claude session, or says why it cannot.
export function carryToClaude({
  agent,
  cwd,
  folder,
}: {
  agent: AgentRef
  cwd: string
  folder: string
}): CarriedSession {
  if (!agent.transcriptPath || !existsSync(agent.transcriptPath)) {
    return {
      carried: false,
      reason: 'its transcript is not available',
    }
  }

  const records = readFileSync(
    agent.transcriptPath,
    'utf8',
  ).split('\n')
    .flatMap(line => {
      try {
        return [JSON.parse(line) as unknown]
      } catch {
        return []
      }
    })
  const { context } = readConversation({ records })
  const first = context[0]

  if (first?.kind === 'compaction' && first.opaque) {
    return {
      carried: false,
      reason: 'its compaction summary is encrypted',
    }
  }

  if (context.length === 0) {
    return {
      carried: false,
      reason: 'it has no conversation',
    }
  }

  return {
    carried: true,
    ...writeClaudeSession({
      context,
      budget: CLAUDE_CONTEXT_BUDGET,
      cwd,
      folder,
    }),
  }
}
