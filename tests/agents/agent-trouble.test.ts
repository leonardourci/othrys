// Runs for: apps/server/accounts, apps/server/agents, apps/server/connection/commands, apps/server/messages, apps/server/workers
// Holds: what Othrys says when an agent is not installed or its account is signed out: in Titan's chat, for a worker, and in place of the model list.
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { TITAN_CARD } from '#titan/identity.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const NOT_FOUND = 'Claude Code native binary not found at claude. Please ensure Claude Code is installed via native installer or specify a valid path with options.pathToClaudeCodeExecutable.'
const SIGNED_OUT = 'Not logged in · Please run /login'
const GET_CLAUDE = 'Claude Code is not installed on this computer. Install it from https://code.claude.com/docs/en/overview'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const withoutClaude = () => vi.stubEnv(
  'PATH',
  process.env.PATH!.split(delimiter)
    .filter(folder => !existsSync(join(
      folder,
      'claude',
    )))
    .join(delimiter),
)

const chatOf = async ({ titan }: { titan: Titan }) => {
  const page = await titan.page()

  try {
    const { thread } = await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    }) as { thread: { conversation: { entries: { text: string }[] } } }

    return thread.conversation.entries.map(({ text }) => text)
  } finally {
    page.close()
  }
}

const saysInChat = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => until({
  what: `Titan's chat to say "${text}"`,
  check: async () => (await chatOf({ titan })).includes(text),
})

const signInCommand = async ({ titan }: { titan: Titan }) => {
  const { accounts } = await titan.owner({
    args: [
      'account',
      'list',
    ],
  }) as { accounts: Record<string, { folder: string }> }

  return `CLAUDE_CONFIG_DIR=${accounts['claude:test']!.folder} claude auth login`
}

test(
  'Titan says where to get an agent that is not installed, and how to sign in to one that is signed out',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Is anybody there?'),
      claudeTurnError: NOT_FOUND,
    })
    withoutClaude()
    await titan.owner({
      args: [
        'send',
        '--text',
        'Is anybody there?',
      ],
    })
    await saysInChat({
      titan,
      text: `${GET_CLAUDE}, then send your message again.`,
    })

    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('And now?'),
      claudeErrorResult: SIGNED_OUT,
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        'And now?',
      ],
    })
    await saysInChat({
      titan,
      text: `claude:test is signed out. Run \`${await signInCommand({ titan })}\` in a terminal, then send your message again.`,
    })
  },
)

test(
  'a worker whose account is signed out is named in Titan\'s chat with the command that signs it in',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Paint the fence'),
      claudeErrorResult: SIGNED_OUT,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Paint the fence',
        '--harness',
        'claude',
        '--folder',
        titan.folder({ name: 'fence' }),
      ],
    })
    await saysInChat({
      titan,
      text: `Paint the fence stopped. claude:test is signed out. Run \`${await signInCommand({ titan })}\` in a terminal, then send your message again.`,
    })
  },
)

test(
  'a model list that cannot be read names the agent that is not installed',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => {
      othrys.claude.models.failure = undefined
      page.close()
    })
    othrys.claude.models.failure = NOT_FOUND
    withoutClaude()

    expect(await page.send({
      name: 'models',
      args: [
        'claude',
        '--refresh',
      ],
    })).toMatchObject({
      type: 'error',
      error: `${GET_CLAUDE}, then reload.`,
    })
  },
)
