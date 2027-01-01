// Runs for: apps/server/accounts, apps/server/agents, apps/server/connection/commands, apps/server/store, apps/server/tasks, apps/server/titan, apps/server/messages, apps/server/workers
// Holds: what Othrys says when an agent is not installed or its login is missing or expired: in Titan's chat, for a worker, in place of the model list and in the log.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { loadTitan } from '#store/store.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { taskStateText } from '../setup/task-folder.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const NOT_FOUND = 'Claude Code native binary not found at claude. Please ensure Claude Code is installed via native installer or specify a valid path with options.pathToClaudeCodeExecutable.'
const SIGNED_OUT = 'Not logged in · Please run /login'
const GET_CLAUDE = 'Claude Code is not installed on this computer. Install it from https://code.claude.com/docs/en/overview'

const REPLACED_READ_CODES = [
  'THREAD_CANCELLED',
  'THREAD_SUPERSEDED',
]

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const withoutProgram = ({ command }: { command: string }) => vi.stubEnv(
  'PATH',
  process.env.PATH!.split(delimiter)
    .filter(folder => !existsSync(join(
      folder,
      command,
    )))
    .join(delimiter),
)

const chatOf = async ({ titan }: { titan: Titan }) => {
  const page = await titan.page()

  try {
    const answer = await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    }) as {
      type: string
      code?: string
      error?: string
      thread?: { conversation?: { entries: { text: string }[] } }
    }

    const readWasReplaced = answer.type === 'error' && REPLACED_READ_CODES.includes(answer.code ?? '')

    if (readWasReplaced) {
      return []
    }

    if (!answer.thread?.conversation) {
      throw new Error(`Conversation read failed: ${answer.code ?? 'missing conversation'} ${answer.error ?? ''}`)
    }

    return answer.thread.conversation.entries.map(({ text }) => text)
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
    withoutProgram({ command: 'claude' })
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

const registerPi = async ({
  titan,
  folder = process.env.PI_CODING_AGENT_DIR!,
}: {
  titan: Titan
  folder?: string
}) => {
  const saved = savedSettings()
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.accounts = saved.accounts
    },
  }))
  await titan.owner({
    args: [
      'account',
      'set',
      'pi:test',
      '--provider',
      'pi',
      '--folder',
      folder,
    ],
  })
}

const turnEndLine = async ({ id }: { id: string }) => {
  await flushLogs()

  return logFiles().flatMap(({ path }) => readFileSync(
    path,
    'utf8',
  ).split('\n'))
    .find(text => text.includes('"turn.end"') && text.includes(id))!
}

test(
  'a worker turn that fails for another reason is logged as a warning with the code TURN_FAILED',
  async () => {
    const titan = await othrys.titan()
    const title = 'Sweep the yard'
    const reason = 'The model is overloaded, try later'
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(title),
      claudeErrorResult: reason,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'yard',
        '--title',
        title,
        '--harness',
        'claude',
        '--folder',
        titan.folder({ name: 'yard' }),
      ],
    })
    await until({
      what: 'the failed turn to be logged',
      check: async () => {
        const { id } = await titan.task({ key: 'yard' })

        return await turnEndLine({ id }) !== undefined
      },
    })
    const { id } = await titan.task({ key: 'yard' })
    const line = await turnEndLine({ id })
    expect(JSON.parse(line)).toMatchObject({
      level: 'warn',
      status: 'failed',
      error: { code: 'TURN_FAILED' },
    })
    expect(line).not.toContain(reason)
  },
)

test.each([
  {
    harness: 'claude',
    refusal: 'Session expired. Please run /login to sign in again.',
    signIn: ({ folder }: { folder: string }) => `CLAUDE_CONFIG_DIR=${folder} claude auth login`,
  },
  {
    harness: 'codex',
    refusal: 'Your access token could not be refreshed. Please log out and sign in again.',
    signIn: ({ folder }: { folder: string }) => `CODEX_HOME=${folder} codex login`,
  },
  {
    harness: 'pi',
    refusal: '[expired-openai]',
    signIn: ({ folder }: { folder: string }) => `PI_CODING_AGENT_DIR='${folder}' pi auth login openai`,
  },
  {
    harness: 'pi',
    refusal: '[expired-anthropic]',
    signIn: ({ folder }: { folder: string }) => `PI_CODING_AGENT_DIR='${folder}' pi auth login anthropic`,
  },
] as const)(
  'a $harness worker whose login expired is named in Titan\'s chat with its sign-in command, and the log names the cause',
  async ({
    harness,
    refusal,
    signIn,
  }) => {
    const titan = await othrys.titan()

    if (harness === 'pi') {
      const folder = join(
        process.env.TMPDIR!,
        'pi-<provider>',
      )
      mkdirSync(
        folder,
        { recursive: true },
      )
      await registerPi({
        titan,
        folder,
      })
    }

    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    const account = `${harness}:test`
    const title = `Mend the gate with ${harness}`
    const match = ({ text }: { text: string }) => text.includes(title)
    othrys.claude.plan({
      titan: titan.id,
      match,
      claudeErrorResult: refusal,
    })
    othrys.codex.plan({
      titan: titan.id,
      match,
      codexTurnError: refusal,
      codexErrorInfo: 'unauthorized',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'gate',
        '--title',
        title,
        '--brief',
        `${title} ${refusal}`,
        '--harness',
        harness,
        '--folder',
        titan.folder({ name: `gate-${harness}` }),
      ],
    })
    await saysInChat({
      titan,
      text: `${title} stopped. ${account} is signed out. Run \`${signIn({ folder: accounts[account]!.folder })}\` in a terminal, then send your message again.`,
    })

    const { id } = await titan.task({ key: 'gate' })
    const line = await turnEndLine({ id })
    expect(JSON.parse(line)).toMatchObject({
      level: 'warn',
      status: 'failed',
      error: { code: 'AUTH_REQUIRED' },
    })
    expect(line).not.toContain(refusal)
  },
)

test(
  'Titan on Pi says in its chat that its login expired and how to sign in again',
  async () => {
    const titan = await othrys.titan()
    await registerPi({ titan })
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'pi' })],
    })
    page.close()
    await titan.owner({
      args: [
        'send',
        '--text',
        'Are you there? [expired-openai]',
      ],
    })
    await until({
      what: 'Pi to refuse the turn',
      check: () => othrys.pi.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.answered === 1),
    })
    await until({
      what: 'the chat to name the expired login once',
      check: async () => (await chatOf({ titan }))
        .filter(text => text.includes('Sign in again with `pi auth login openai`')).length === 1,
    })
  },
)

test.each([
  {
    harness: 'claude',
    advice: GET_CLAUDE,
  },
  {
    harness: 'pi',
    advice: 'Pi is not installed on this computer. Install it from https://pi.dev/',
  },
] as const)(
  'a $harness model list that cannot be read names the agent that is not installed',
  async ({
    harness,
    advice,
  }) => {
    const titan = await othrys.titan()

    if (harness === 'pi') {
      await registerPi({ titan })
      const spawnPi = othrys.pi.spawnPi
      onTestFinished(async () => {
        othrys.pi.spawnPi = spawnPi
        await othrys.restart()
      })

      othrys.pi.spawnPi = () => {
        throw new Error('spawn pi ENOENT')
      }

      await othrys.restart()
    } else {
      othrys.claude.models.failure = NOT_FOUND
    }

    const page = await titan.page()
    onTestFinished(() => {
      othrys.claude.models.failure = undefined
      page.close()
    })
    withoutProgram({ command: harness })

    expect(await page.send({
      name: 'models',
      args: [
        harness,
        '--refresh',
      ],
    })).toMatchObject({
      type: 'error',
      error: `${advice}, then reload.`,
    })
  },
)

test.each([
  { harness: 'codex' },
  { harness: 'claude' },
] as const)(
  'a failed $harness worker keeps the provider reason on its card and in state.md after restart, and tells Titan',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const title = `Account refuses the model on ${harness}`
    const reason = 'The gpt-6.1-sol model is not supported when using Codex with a ChatGPT account.'
    const match = ({ text }: { text: string }) => text.includes(title)
    othrys.codex.plan({
      titan: titan.id,
      match,
      codexTurnError: reason,
      codexErrorInfo: 'model_not_found',
    })
    othrys.claude.plan({
      titan: titan.id,
      match,
      claudeErrorResult: reason,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'refused-model',
        '--title',
        title,
        '--harness',
        harness,
        '--folder',
        titan.folder({ name: 'refused-model' }),
      ],
    })
    const { id } = await titan.task({ key: 'refused-model' })

    const status = async () => {
      const { state } = loadTitan({ titanId: titan.id })

      return cardStatus({
        card: state.cards[id]!,
        sessions: state.sessions,
      })
    }

    await until({
      what: 'the provider reason on the stopped card',
      check: async () => (await status()).reason === reason,
    })
    await until({
      what: 'the provider reason in state.md',
      check: () => taskStateText({ task: id }).includes(reason),
    })
    await saysInChat({
      titan,
      text: `${title} stopped. ${reason}`,
    })
    await othrys.restart({ restored: titan })
    expect((await status()).reason).toBe(reason)
    expect(taskStateText({ task: id })).toContain(reason)
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--text',
        'Continue with another turn',
      ],
    })
    await until({
      what: 'the next turn to clear the old failure',
      check: async () => {
        const card = loadTitan({ titanId: titan.id }).state.cards[id]!
        const { kind } = await status()

        return kind !== 'failed'
          && (card.activity === 'working' || card.activity === 'finished')
          && card.turnError === undefined
          && card.stopCause !== 'failed'
      },
    })
  },
)
