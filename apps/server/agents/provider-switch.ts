import { readFileSync } from 'node:fs'
import { writeClaudeSession } from './claude-writer.ts'
import { writeCodexSession } from './codex-writer.ts'
import { writePiSession } from './pi-writer.ts'
import { readConversation } from './transcripts.ts'
import type { AgentRef } from '#workers/model.ts'
import { PROVIDERS, type Harness } from './providers.ts'
import type { ConversationEntry } from './conversation.ts'

const CONTEXT_TOKEN_BUDGET = 150_000

type SessionWriter = ({
  context,
  budget,
  cwd,
  folder,
}: {
  context: ConversationEntry[]
  budget: number
  cwd: string
  folder: string
}) => {
  session: string
  path: string
  skipped: string[]
} | undefined

const WRITERS: Record<Harness, SessionWriter> = {
  claude: writeClaudeSession,
  codex: writeCodexSession,
  pi: writePiSession,
  agent: () => undefined,
}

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

export function carryConversation({
  agent,
  cwd,
  folder,
  to,
}: {
  agent: AgentRef
  cwd: string
  folder: string
  to: Harness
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

    operation = `write the ${PROVIDERS[to].name} session`
    const session = WRITERS[to]({
      context,
      budget: CONTEXT_TOKEN_BUDGET,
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
