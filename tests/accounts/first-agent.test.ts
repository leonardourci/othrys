// Runs for: apps/server/accounts, apps/server/titan
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { firstSignInsRead } from '#accounts/first-agents.ts'
import { loadTitan } from '#store/store.ts'
import { restartUnsavedHomeWithOnly, SIGNED_IN, SIGNED_OUT, writeAgentProgram } from '../setup/agent-programs.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys
let withAccounts: ReturnType<typeof savedSettings>
beforeAll(async () => {
  othrys = await startOthrys()
  withAccounts = savedSettings()
})

const document = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) => (await titan.owner({
  args: [
    'rule',
    'show',
  ],
})).document as {
  accounts: object
  default: { harness: string }[]
}

test(
  'a Titan that got Claude Code before it ever worked, on a computer without it, answers with the agent that is there',
  async () => {
    editSettings({
      change: ({ document }) => {
        document.dispatch = withAccounts.dispatch
        document.accounts = withAccounts.accounts
      },
    })
    const titan = await othrys.titan()
    const shown = await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })
    expect(shown.titan.titan.agent).toMatchObject({ harness: 'claude' })
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const session = await titan.chat({ text: 'Plan after the update' })

    expect(session.provider).toBe('codex')
  },
)

test(
  'on a computer with only Codex, a new installation answers the first message with Codex',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan a small improvement' })

    expect(session.provider).toBe('codex')
    expect(Object.keys((await document({ titan })).accounts)).toEqual(['codex:personal'])
  },
)

test(
  'a new Titan starts with the agent that is signed in, and with Claude Code once both are',
  async () => {
    const firstAgent = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) =>
      (await document({ titan })).default[0]?.harness
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {
        claude: SIGNED_OUT.claude,
        codex: SIGNED_IN.codex,
      },
    })
    const anyTitan = await othrys.titan()
    await until({
      what: 'the signed-out Claude Code to step back',
      check: async () => await firstAgent({ titan: anyTitan }) === 'codex',
    })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan another improvement' })

    expect(session.provider).toBe('codex')

    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_IN,
    })
    await until({
      what: 'Claude Code to come first again',
      check: async () => await firstAgent({ titan: anyTitan }) === 'claude',
    })
  },
)

test(
  'the first message waits until the sign-ins are read and goes to the signed-in Codex, a later one does not wait',
  async () => {
    const answers = join(
      homedir(),
      'claude-answers',
    )

    const restartWhileClaudeIsAsked = () => {
      rmSync(
        answers,
        { force: true },
      )

      return restartUnsavedHomeWithOnly({
        othrys,
        agents: {
          claude: `while [ ! -e "${answers}" ]; do sleep 0.1; done; ${SIGNED_OUT.claude}`,
          codex: SIGNED_IN.codex,
        },
      })
    }

    const letClaudeAnswer = () => writeFileSync(
      answers,
      '',
    )
    onTestFinished(letClaudeAnswer)
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_IN,
    })
    const titan = await othrys.titan()
    await until({
      what: 'Claude Code to come first',
      check: async () => (await document({ titan })).default[0]?.harness === 'claude',
    })

    await restartWhileClaudeIsAsked()
    const text = 'Plan before the sign-ins are known'
    const answered = titan.chat({ text })
    await until({
      what: 'the message to be saved',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.some(message => message.text === text),
    })
    letClaudeAnswer()
    expect((await answered).provider).toBe('codex')

    await restartWhileClaudeIsAsked()
    let areSignInsRead = false
    void firstSignInsRead().then(() => {
      areSignInsRead = true
    })
    expect((await titan.chat({ text: 'Go on at once' })).provider).toBe('codex')
    expect(areSignInsRead).toBe(false)
  },
)

test(
  'an agent signed in from a terminal gets the first message once the first page shows it as ready',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_OUT,
    })
    await firstSignInsRead()
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())
    writeAgentProgram({
      harness: 'codex',
      body: SIGNED_IN.codex,
    })
    expect(await page.send({
      name: 'setup',
      args: ['found'],
    })).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({
          id: 'codex',
          auth: 'ready',
        }),
      ]),
    })

    expect((await titan.chat({ text: 'Plan after the sign-in' })).provider).toBe('codex')
  },
)

const startsTasks = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) => titan.owner({
  args: [
    'task',
    'create',
    '--title',
    'A first task',
    '--level',
    'medium',
    '--folder',
    titan.folder({ name: 'first-task' }),
  ],
})

test(
  'on a computer with only Pi, the first message and the first task go to Pi',
  async () => {
    writeFileSync(
      join(
        process.env.PI_CODING_AGENT_DIR!,
        'auth.json',
      ),
      '{}',
    )
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { pi: 'exit 0' },
    })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan with Pi' })

    expect(session.provider).toBe('pi')
    expect(await startsTasks({ titan })).toMatchObject({ launch: 'started' })
  },
)

test(
  'with only a command the owner added, the first message and the first task go to that command',
  async () => {
    const heard = join(
      homedir(),
      'my-agent-heard',
    )
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {},
      commands: {
        mine: {
          label: 'My agent',
          models: ['tiny'],
          command: [
            process.execPath,
            '-e',
            `process.stdin.resume().on('end', () => { require('node:fs').writeFileSync(${JSON.stringify(heard)}, ''); console.log('Here is a plan') })`,
          ],
        },
      },
    })
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'send',
        '--text',
        'Plan with my agent',
      ],
    })
    await until({
      what: 'the added command to get the first message',
      check: () => existsSync(heard),
    })

    expect(await startsTasks({ titan })).toMatchObject({ launch: 'started' })
  },
)
