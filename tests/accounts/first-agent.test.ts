// Runs for: apps/server/accounts, apps/server/titan
import { existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { restartUnsavedHomeWithOnly, SIGNED_IN, SIGNED_OUT } from '../setup/agent-programs.ts'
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
