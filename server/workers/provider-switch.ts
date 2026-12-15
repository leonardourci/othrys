import { readFileSync } from 'node:fs'
import { writeClaudeSession } from './claude-writer.ts'
import { readConversation } from './transcripts.ts'
import type { AgentRef } from './model.ts'

const CLAUDE_CONTEXT_TOKEN_BUDGET = 150_000

type CarriedSession =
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

export function carryToClaude({
  agent,
  cwd,
  folder,
}: {
  agent: AgentRef
  cwd: string
  folder: string
}): CarriedSession {
  if (!agent.transcriptPath) {
    return {
      carried: false,
      reason: 'its transcript is not available',
    }
  }

  let operation = 'read the previous transcript'

  try {
    const records = readFileSync(
      agent.transcriptPath,
      'utf8',
    ).split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line) as unknown)
    const { context } = readConversation({ records })
    const first = context[0]

    if (first?.kind === 'compaction' && first.opaque) {
      return {
        carried: false,
        reason: 'its compaction summary is encrypted',
      }
    }

    operation = 'write the Claude session'
    const session = writeClaudeSession({
      context,
      budget: CLAUDE_CONTEXT_TOKEN_BUDGET,
      cwd,
      folder,
    })

    if (!session) {
      return {
        carried: false,
        reason: 'it has no transferable conversation',
      }
    }

    return {
      carried: true,
      ...session,
    }
  } catch (error) {
    let cause = 'invalid transcript'

    if (error instanceof Error && 'code' in error) {
      cause = String(error.code)
    } else if (error instanceof Error && !(error instanceof SyntaxError)) {
      cause = error.name
    }

    return {
      carried: false,
      reason: `could not ${operation} (${cause})`,
    }
  }
}
