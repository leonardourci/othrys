// Runs for: apps/server/agents, apps/server/setup, apps/server/accounts, apps/server/settings, apps/server/cli, apps/server/titan, apps/server/connection/commands
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { readHomeServer } from '#app/server-state.ts'
import type { Found } from '#setup/found.ts'
import { agentTrouble } from '#agents/agent-trouble.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { restartUnsavedHomeWithOnly, writeAcpProgram } from '../setup/agent-programs.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { gone } from '../setup/runner-agents.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => {
  const saved = savedSettings()
  const previousFailure = othrys.claude.models.failure
  othrys.claude.models.failure = 'native binary not found'
  onTestFinished(() => {
    othrys.claude.models.failure = previousFailure
  })
  onTestFinished(() => editSettings({
    change: ({ document }) => Object.assign(
      document,
      saved,
    ),
  }))
})

const install = ({ flags = [] }: { flags?: string[] } = {}) => writeAcpProgram({
  command: 'opencode',
  flags,
})

const heard = (): {
  kind: string
  text?: string
  pid: number
  parentPid: number
}[] => {
  const path = join(
    process.env.OTHRYS_HOME!,
    'acp-heard.jsonl',
  )

  const contents = existsSync(path) ? readFileSync(
    path,
    'utf8',
  ) : ''
  const lastNewline = contents.lastIndexOf('\n')

  if (lastNewline < 0) {
    return []
  }

  return contents.slice(
    0,
    lastNewline,
  ).split('\n')
    .map(line => JSON.parse(line))
}

test(
  'found ACP programs connect through the catalog with their own launch arguments and unknown sign-in',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {},
    })
    const programs = [
      {
        command: 'gemini',
        args: ['--acp'],
      },
      {
        command: 'qwen',
        args: ['--acp'],
      },
      {
        command: 'copilot',
        args: [
          '--acp',
          '--stdio',
        ],
      },
      {
        command: 'kimi',
        args: ['acp'],
      },
      {
        command: 'droid',
        args: [
          'exec',
          '--output-format',
          'acp',
        ],
      },
      {
        command: 'goose',
        args: ['acp'],
      },
      {
        command: 'crush',
        args: ['acp'],
      },
    ]

    for (const program of programs) {
      writeAcpProgram({
        command: program.command,
        expectedArgs: program.args,
      })
    }

    const titan = await othrys.titan()
    const count = heard().length

    for (const {
      command,
      args,
    } of programs) {
      const answer = await titan.owner({
        args: [
          'setup',
          'agent',
          command,
          'connect',
        ],
      }) as unknown as Found
      expect(answer.agents.find(agent => agent.id === command)).toMatchObject({
        installation: 'found',
        connection: 'connected',
        account: `agent:${command}`,
        auth: 'unknown',
        signInCommand: expect.any(String),
      })
      expect(savedSettings().global.agents[command]?.command).toEqual([
        command,
        ...args,
      ])
    }

    expect(heard().slice(count)
      .map(row => row.kind)).toEqual(programs.map(() => 'initialize'))
  },
)

test(
  'one press connects ACP once without a model turn, and unknown sign-in can answer the first message',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {},
    })
    install({ flags: ['--hold-init'] })
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())
    expect(await page.send({
      name: 'models',
      args: ['claude'],
    })).toMatchObject({
      type: 'receipt',
      models: [],
    })
    const before = savedSettings()
    const count = heard().length
    const ready = join(
      process.env.OTHRYS_HOME!,
      'initialize-ready',
    )
    rmSync(
      ready,
      { force: true },
    )
    onTestFinished(() => writeFileSync(
      ready,
      '',
    ))
    const first = page.send({
      name: 'setup',
      args: [
        'agent',
        'opencode',
        'connect',
      ],
    })
    const probe = await until({
      what: 'the held ACP handshake to begin',
      check: () => heard().slice(count)
        .find(row => row.kind === 'initialize'),
    })
    const secondPage = await titan.page()
    onTestFinished(() => secondPage.close())
    const second = secondPage.send({
      name: 'setup',
      args: [
        'agent',
        'opencode',
        'connect',
      ],
    })
    expect(await secondPage.send({
      name: 'task',
      args: [
        'create',
        '--no-start',
        '--key',
        'during-connect',
        '--title',
        'While Connect waits',
      ],
    })).toMatchObject({ type: 'receipt' })
    writeFileSync(
      ready,
      '',
    )
    const answers = await Promise.all([
      first,
      second,
    ])
    await gone({ pid: probe.pid })

    for (const answer of answers) {
      expect(answer).toMatchObject({
        agents: expect.arrayContaining([
          expect.objectContaining({
            id: 'opencode',
            account: 'agent:opencode',
            connection: 'connected',
            auth: 'unknown',
            actions: [],
          }),
        ]),
      })
    }

    expect(heard().slice(count)
      .map(row => row.kind)).toEqual(['initialize'])
    const after = savedSettings()
    expect(after.global.agents).toEqual({
      opencode: {
        label: 'OpenCode',
        command: [
          'opencode',
          'acp',
        ],
        transport: 'acp',
        models: ['default'],
      },
    })
    expect(after.accounts).toEqual(before.accounts)
    expect(after.dispatch).toEqual(before.dispatch)
    expect(after.poleis).toEqual(before.poleis)
    expect(existsSync(join(
      process.env.OTHRYS_HOME!,
      'agents',
      'opencode',
    ))).toBe(true)
    await titan.owner({
      args: [
        'send',
        '--text',
        'Hello through the connected agent',
      ],
    })
    await until({
      what: 'the connected agent to hear the first message',
      check: () => heard().some(row => row.kind === 'prompt' && row.text?.endsWith('Hello through the connected agent')),
    })
    expect(loadTitan({ titanId: titan.id }).state.cards.$titan?.agent).toMatchObject({
      provider: 'agent',
      account: 'agent:opencode',
    })
  },
)

test(
  'Connect preserves an existing command and saved choices, and repeating it creates no second account',
  async () => {
    const plain = {
      label: 'My existing command',
      command: ['my-existing-command'],
      models: ['default'],
    }
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {},
      commands: { opencode: plain },
    })
    install()
    const titan = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.dispatch = {
          main: 'agent:opencode',
          default: [
            {
              harness: 'agent',
              account: 'agent:opencode',
            },
          ],
        }
        document.poleis = {
          personal: {
            folders: [],
            accounts: ['agent:opencode'],
          },
          other: {
            folders: [],
            accounts: ['agent:opencode'],
          },
        }
      },
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'personal',
      ],
    })
    const before = savedSettings()
    const probesBefore = heard().length
    await titan.owner({
      args: [
        'setup',
        '--reason',
        'Connect regression',
        'agent',
        'opencode',
        'connect',
      ],
    })
    const probe = heard().slice(probesBefore)
      .find(row => row.kind === 'initialize')!
    expect(probe.parentPid).toBe((await readHomeServer())?.pid)
    await gone({ pid: probe.pid })
    const first = savedSettings()
    expect(first.global.agents.opencode).toEqual(plain)
    expect(first.global.agents['opencode-2']).toMatchObject({
      transport: 'acp',
      command: [
        'opencode',
        'acp',
      ],
    })
    expect(agentTrouble({
      harness: 'agent',
      account: 'agent:opencode-2',
      error: 'Authentication required',
    })).toEqual({
      code: 'AUTH_REQUIRED',
      advice: 'OpenCode is signed out. Run `opencode auth login` in a terminal',
    })
    expect(agentTrouble({
      harness: 'agent',
      account: 'agent:opencode',
      error: 'Authentication required',
    })).toBeUndefined()
    expect(agentTrouble({
      harness: 'agent',
      account: 'agent:opencode-2',
      error: 'The model is unavailable',
    })).toBeUndefined()
    expect(first.dispatch).toEqual(before.dispatch)
    expect(first.accounts).toEqual(before.accounts)
    expect(first.poleis).toEqual(before.poleis)
    const count = heard().length
    const result = await titan.owner({
      args: [
        'setup',
        'agent',
        'opencode',
        'connect',
      ],
    }) as unknown as Found
    expect(savedSettings()).toEqual(first)
    expect(heard()).toHaveLength(count)
    expect(result.agents.filter(agent => agent.id === 'opencode')).toHaveLength(1)
    expect(result.agents.find(agent => agent.id === 'opencode')).toMatchObject({ account: 'agent:opencode-2' })
    expect(result.agents.find(agent => agent.id === 'opencode')?.limitations).toEqual(expect.arrayContaining([expect.objectContaining({ feature: 'polis' })]))
    editSettings({
      change: ({ document }) => {
        document.global.agentsInRunner = true
        document.poleis!.personal!.accounts.push('agent:opencode-2')
      },
    })
    await othrys.restart({ restored: { id: titan.id } })
    const client = await titan.page()
    onTestFinished(() => client.close())
    await client.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'agent',
          account: 'agent:opencode-2',
          model: 'local/free',
        }),
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        '[auth-error]',
      ],
    })
    await until({
      what: 'the connected alias to save its sign-in advice through the runner',
      check: () => {
        const path = loadTitan({ titanId: titan.id }).state.cards.$titan?.agent?.transcriptPath

        return path && existsSync(path) && readFileSync(
          path,
          'utf8',
        ).includes('OpenCode is signed out. Run `opencode auth login` in a terminal')
      },
    })
    expect(loadTitan({ titanId: titan.id }).state.cards.$titan?.agent?.account).toBe('agent:opencode-2')
  },
)

test(
  'a refused ACP handshake leaves settings untouched and an absent or unknown program cannot connect',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {},
    })
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())
    const before = savedSettings()
    expect(await page.send({
      name: 'setup',
      args: [
        'agent',
        'opencode',
        'connect',
      ],
    })).toMatchObject({
      type: 'error',
      code: 'UNAVAILABLE',
      error: expect.stringContaining('not installed'),
    })
    expect(savedSettings()).toEqual(before)
    install({ flags: ['--v2'] })
    const probesBefore = heard().length
    expect(await page.send({
      name: 'setup',
      args: [
        'agent',
        'opencode',
        'connect',
      ],
    })).toMatchObject({
      type: 'error',
      code: 'UNAVAILABLE',
      error: expect.stringContaining('ACP protocol 2 is unsupported'),
    })
    expect(savedSettings()).toEqual(before)
    const probe = heard().slice(probesBefore)
      .find(row => row.kind === 'initialize')!
    await gone({ pid: probe.pid })
    expect(await page.send({
      name: 'setup',
      args: [
        'agent',
        'not-an-agent',
        'connect',
      ],
    })).toMatchObject({
      type: 'error',
      code: 'NOT_FOUND',
    })
    expect(await page.send({
      name: 'setup',
      args: [
        'agent',
        'opencode',
        'connect',
        '--account',
        'agent:nope',
      ],
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
    expect(savedSettings()).toEqual(before)
    expect(await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'claude' })],
    })).toMatchObject({ type: 'receipt' })
    expect(await page.send({
      name: 'models',
      args: [
        'claude',
        '--refresh',
      ],
    })).toMatchObject({
      type: 'error',
      error: expect.stringContaining('Claude Code is not installed'),
    })
  },
)
