// Runs for: apps/server/agents, apps/server/accounts, apps/server/setup, apps/server/cli, apps/server/connection
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { WAIT_MS } from '../setup/until.ts'
import { answerQuota } from '../setup/quota.ts'
import type { Found } from '#setup/found.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { loginClis } from '../setup/login-clis.ts'

interface FoundAgent {
  id: string
  label: string
  installation: 'found' | 'missing' | 'unrecognized'
  connection: 'connected' | 'available'
  auth: 'ready' | 'needs-sign-in' | 'unknown'
  account?: string
  transport: string
  actions: {
    type: string
    command: string
  }[]
}

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(() => {
  const saved = savedSettings()
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.accounts = saved.accounts
      document.dispatch = saved.dispatch
      document.global.agents = saved.global.agents
    },
  }))
})
afterEach(() => vi.unstubAllEnvs())

const onlyPrograms = ({ programs }: { programs: Record<string, string> }) => {
  const bin = join(
    process.env.TMPDIR!,
    `discovery-${randomUUID()}`,
  )
  mkdirSync(bin)

  for (const [
    name,
    body,
  ] of Object.entries(programs)) {
    writeFileSync(
      join(
        bin,
        name,
      ),
      `#!/bin/sh\n${body}\n`,
      { mode: 0o755 },
    )
  }

  vi.stubEnv(
    'PATH',
    bin,
  )
}

test(
  'a held discovery keeps login actions paired with the configuration it read',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'old-profile' })
    const nextFolder = titan.folder({ name: 'new-profile' })

    for (const login of [
      folder,
      nextFolder,
    ]) {
      mkdirSync(
        login,
        { recursive: true },
      )
      answerQuota({
        login,
        answer: 'codex-week',
      })
    }

    const bin = loginClis()
    const hold = join(
      folder,
      'hold',
    )
    const held = join(
      folder,
      'held',
    )
    onTestFinished(() => rmSync(
      hold,
      { force: true },
    ))
    editSettings({
      change: ({ document }) => {
        document.accounts = {
          'codex:snapshot': {
            provider: 'codex',
            folder,
          },
        }
        document.global.agents = {}
        document.dispatch = {
          main: 'codex:snapshot',
          default: [
            {
              harness: 'codex',
              account: 'codex:snapshot',
            },
          ],
        }
      },
    })
    writeFileSync(
      join(
        bin,
        'codex',
      ),
      `#!${process.execPath}
const { existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const folder = process.env.CODEX_HOME
const hold = join(folder, 'hold')
const pause = new Int32Array(new SharedArrayBuffer(4))
const deadline = Date.now() + ${WAIT_MS}
const POLL_MS = 50
if (existsSync(hold)) writeFileSync(join(folder, 'held'), '')
while (existsSync(hold) && Date.now() < deadline) Atomics.wait(pause, 0, 0, POLL_MS)
if (existsSync(hold)) process.exit(2)
console.log('Not logged in')
process.exit(1)
`,
      { mode: 0o755 },
    )
    writeFileSync(
      hold,
      '',
    )
    const client = await titan.page()
    onTestFinished(() => client.close())
    const finding = client.send({
      name: 'setup',
      args: ['found'],
    })
    await until({
      what: 'the old configuration lookup to pause',
      check: () => existsSync(held),
    })
    await titan.owner({
      args: [
        'account',
        'set',
        'codex:snapshot',
        '--provider',
        'codex',
        '--folder',
        nextFolder,
      ],
    })
    rmSync(
      hold,
      { force: true },
    )
    const answer = await finding as unknown as Found
    expect(answer.agents.find(agent => agent.account === 'codex:snapshot')?.signInCommand).toContain(folder)
    expect(answer.dispatchDocument?.document.accounts['codex:snapshot']?.folder).toBe(folder)
  },
)

test(
  'the agent list finds a non-native CLI without claiming that installation is sign-in',
  async () => {
    const titan = await othrys.titan()
    onlyPrograms({
      programs: {
        opencode: 'echo "This command must not run during discovery" >&2; exit 2',
      },
    })
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents[0]).toMatchObject({
      id: 'opencode',
      label: 'OpenCode',
      installation: 'found',
      connection: 'available',
      auth: 'unknown',
      transport: 'acp',
      actions: [
        {
          type: 'connect',
          command: 'othrys setup agent opencode connect',
        },
      ],
    })
    expect(agents.filter(agent => agent.auth === 'ready')).toEqual([])
    expect(agents.find(agent => agent.id === 'claude')).toMatchObject({
      installation: 'missing',
      auth: 'unknown',
      actions: [
        {
          type: 'install',
          command: 'curl -fsSL https://claude.ai/install.sh | bash',
        },
      ],
    })
  },
)

test(
  'the CLI and page share real sign-in facts and put ready installations before signed-out ones',
  async () => {
    const titan = await othrys.titan()
    loginClis()
    const { accounts } = await titan.owner({
      args: [
        'account',
        'list',
      ],
    }) as { accounts: Record<string, { folder: string }> }
    writeFileSync(
      join(
        accounts['claude:test']!.folder,
        'signed-out',
      ),
      '',
    )
    onTestFinished(() => rmSync(
      join(
        accounts['claude:test']!.folder,
        'signed-out',
      ),
      { force: true },
    ))
    const page = await titan.page()
    onTestFinished(() => page.close())
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents.find(agent => agent.account === 'claude:test')).toMatchObject({
      auth: 'needs-sign-in',
      actions: [
        {
          type: 'sign-in',
          command: expect.stringContaining('claude auth login'),
        },
      ],
    })
    expect(agents[0]).toMatchObject({
      id: 'codex',
      account: 'codex:test',
      auth: 'ready',
    })
    expect(await page.send({
      name: 'agents',
      args: [],
    })).toMatchObject({
      type: 'receipt',
      agents,
    })
    const other = join(
      process.env.TMPDIR!,
      'another account home',
    )
    mkdirSync(other)
    writeFileSync(
      join(
        other,
        'cli-broken',
      ),
      '',
    )
    editSettings({
      change: ({ document }) => {
        document.accounts!['codex:test']!.folder = other
      },
    })
    const failed = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(failed.agents.find(agent => agent.account === 'codex:test')).toMatchObject({
      auth: 'unknown',
      actions: [],
    })
  },
)

test(
  'configured commands are discovered from their executable without starting a turn',
  async () => {
    const titan = await othrys.titan()
    const command = join(
      process.env.TMPDIR!,
      'configured-discovery-command',
    )
    const ran = `${command}.ran`
    onlyPrograms({ programs: { opencode: 'exit 2' } })
    writeFileSync(
      command,
      `#!/bin/sh\necho ran > '${ran}'\nexit 23\n`,
      { mode: 0o755 },
    )
    editSettings({
      change: ({ document }) => {
        delete document.dispatch.main
        document.global.agents = {
          custom: {
            label: 'My CLI',
            command: [command],
            models: ['default'],
          },
        }
      },
    })
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents[0]?.account).toBe('agent:custom')
    expect(agents.find(agent => agent.account === 'agent:custom')).toMatchObject({
      label: 'My CLI',
      installation: 'found',
      connection: 'connected',
      auth: 'unknown',
      transport: 'command',
      actions: [],
    })
    expect(existsSync(ran)).toBe(false)
  },
)

test(
  'setup accepts an installed Pi without requiring one of the other native CLIs',
  async () => {
    const titan = await othrys.titan()
    onlyPrograms({ programs: { pi: 'exit 2' } })
    editSettings({
      change: ({ document }) => {
        document.accounts = {}
        document.global.agents = {}
        delete document.dispatch.main
      },
    })
    const page = await titan.page()
    onTestFinished(() => page.close())
    const answer = await page.send({
      name: 'setup',
      args: ['check'],
    })

    for (const name of [
      'agent-cli',
      'agent-login',
    ]) {
      expect(answer).toMatchObject({
        type: 'receipt',
        missing: expect.not.arrayContaining([expect.objectContaining({ name })]),
      })
    }
  },
)

test(
  'ready configured accounts keep their chosen main account and saved order',
  async () => {
    const titan = await othrys.titan()
    onlyPrograms({ programs: { codex: 'echo "Logged in"' } })
    const names = [
      'codex:z',
      'codex:a',
      'codex:m',
    ]
    const folders = names.map(name => {
      const folder = join(
        process.env.TMPDIR!,
        name.replace(
          ':',
          '-',
        ),
      )
      mkdirSync(folder)

      return folder
    })
    editSettings({
      change: ({ document }) => {
        document.accounts = Object.fromEntries(names.map((
          name,
          index,
        ) => [
          name,
          {
            provider: 'codex',
            folder: folders[index]!,
          },
        ]))
        document.dispatch.main = 'codex:a'
      },
    })
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents.filter(agent => agent.auth === 'ready').map(agent => agent.account)).toEqual([
      'codex:a',
      'codex:z',
      'codex:m',
    ])
  },
)

test(
  'automatic discovery breaks unknown-auth ties by name instead of synthesized account order',
  async () => {
    const titan = await othrys.titan()
    onlyPrograms({
      programs: {
        pi: 'exit 2',
        opencode: 'exit 2',
      },
    })
    vi.stubEnv(
      'PI_CODING_AGENT_DIR',
      join(
        process.env.TMPDIR!,
        'pi-without-sign-in',
      ),
    )
    editSettings({
      change: ({ document }) => {
        Object.assign(
          document,
          {
            accounts: undefined,
            dispatch: undefined,
          },
        )
        document.global.agents = {}
      },
    })
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents.find(agent => agent.id === 'pi')).toMatchObject({ auth: 'unknown' })
    expect(agents.filter(agent => agent.installation === 'found').map(agent => agent.id)).toEqual([
      'opencode',
      'pi',
    ])
  },
)

test(
  'Pi sign-in stays unknown until its provider is checked, then follows the verified reading',
  async () => {
    const titan = await othrys.titan()
    const folder = join(
      process.env.TMPDIR!,
      'pi-stale-sign-in',
    )
    mkdirSync(folder)
    writeFileSync(
      join(
        folder,
        'auth.json',
      ),
      '{}',
    )
    vi.stubEnv(
      'PI_CODING_AGENT_DIR',
      folder,
    )
    onlyPrograms({ programs: { pi: 'exit 1' } })
    editSettings({
      change: ({ document }) => {
        document.accounts = {
          'pi:stale': {
            provider: 'pi',
            folder,
          },
        }
      },
    })
    const { agents } = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(agents.find(agent => agent.account === 'pi:stale')).toMatchObject({
      installation: 'found',
      auth: 'unknown',
      actions: [],
    })
    loginClis()
    editSettings({
      change: ({ document }) => {
        document.dispatch.default = [
          {
            harness: 'pi',
            account: 'pi:stale',
            model: 'test/local',
          },
        ]
      },
    })
    await titan.owner({
      args: [
        'usage',
        '--refresh',
      ],
    })
    const signedOut = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(signedOut.agents.find(agent => agent.account === 'pi:stale')).toMatchObject({
      auth: 'needs-sign-in',
      actions: [expect.objectContaining({ type: 'sign-in' })],
    })
    writeFileSync(
      join(
        folder,
        'ready',
      ),
      '',
    )
    await titan.owner({
      args: [
        'usage',
        '--refresh',
      ],
    })
    const signedIn = await titan.owner({ args: ['agents'] }) as { agents: FoundAgent[] }
    expect(signedIn.agents.find(agent => agent.account === 'pi:stale')).toMatchObject({
      auth: 'ready',
      actions: [],
    })
  },
)

test(
  'a sign-in runs for the account that is named, for the first listed one without a name, and for no other',
  async () => {
    const titan = await othrys.titan()
    onlyPrograms({
      programs: {
        claude: `if [ "$1 $2" = "auth login" ]; then /bin/rm "$CLAUDE_CONFIG_DIR/signed-out"; exit 0; fi
if [ -f "$CLAUDE_CONFIG_DIR/signed-out" ]; then echo '{"loggedIn":false}'; exit 1; fi
echo '{"loggedIn":true}'`,
      },
    })
    vi.stubEnv(
      'SHELL',
      '/usr/bin/true',
    )
    const names = [
      'claude:first',
      'claude:second',
      'claude:third',
    ]
    editSettings({
      change: ({ document }) => {
        document.accounts = Object.fromEntries(names.map(name => {
          const folder = join(
            process.env.TMPDIR!,
            name.replace(
              ':',
              '-',
            ),
          )
          mkdirSync(folder)
          writeFileSync(
            join(
              folder,
              'signed-out',
            ),
            '',
          )

          return [
            name,
            {
              provider: 'claude',
              folder,
            },
          ]
        }))
        document.dispatch.main = 'claude:first'
      },
    })
    const signIn = [
      'setup',
      'agent',
      'claude',
      'sign-in',
    ]
    const signedIn = ({ agents }: { agents: FoundAgent[] }) => agents
      .filter(agent => agent.auth === 'ready')
      .map(agent => agent.account)

    expect(await titan.ownerRefused({
      args: [
        ...signIn,
        '--account',
        'claude:unknown',
      ],
    })).toMatchObject({ code: 'NOT_FOUND' })
    expect(signedIn(await titan.owner({
      args: [
        ...signIn,
        '--account',
        'claude:second',
      ],
    }) as { agents: FoundAgent[] })).toEqual(['claude:second'])
    expect(signedIn(await titan.owner({ args: signIn }) as { agents: FoundAgent[] })).toEqual([
      'claude:first',
      'claude:second',
    ])
  },
)
