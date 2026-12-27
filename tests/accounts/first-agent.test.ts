// Runs for: apps/server/accounts, apps/server/titan
import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { editSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

const SIGNED_IN = {
  claude: 'echo \'{"loggedIn":true}\'',
  codex: 'echo "Logged in"',
}
const SIGNED_OUT = {
  claude: 'echo \'{"loggedIn":false}\'; exit 1',
  codex: 'echo "Not logged in"; exit 1',
}

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

// A fresh home on a computer whose only agent programs are these.
const freshHome = async ({ agents }: { agents: Partial<Record<'claude' | 'codex', string>> }) => {
  const bin = join(
    homedir(),
    'agents',
  )
  rmSync(
    bin,
    {
      recursive: true,
      force: true,
    },
  )
  mkdirSync(
    bin,
    { recursive: true },
  )

  for (const [
    name,
    body,
  ] of Object.entries(agents)) {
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
    `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  await othrys.restart({
    whileStopped: () => editSettings({
      change: ({ document }) => {
        Object.assign(
          document,
          {
            dispatch: undefined,
            accounts: undefined,
            poleis: undefined,
          },
        )
      },
    }),
  })

  const titan = await othrys.titan()

  const accounts = async () => {
    const shown = await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })

    return Object.keys(shown.document.accounts as object)
  }

  return {
    titan,
    accounts,
  }
}

test(
  'on a computer with only Codex, a fresh installation answers the first message with Codex',
  async () => {
    const {
      titan,
      accounts,
    } = await freshHome({ agents: { codex: SIGNED_IN.codex } })
    const session = await titan.chat({ text: 'Plan a small improvement' })

    expect(session.provider).toBe('codex')
    expect(await accounts()).toEqual(['codex:personal'])
  },
)

test(
  'a fresh installation starts with the agent that is signed in, and offers both once both are',
  async () => {
    const {
      titan,
      accounts,
    } = await freshHome({
      agents: {
        claude: SIGNED_OUT.claude,
        codex: SIGNED_IN.codex,
      },
    })
    await until({
      what: 'the signed-out Claude Code to leave the choice',
      check: async () => (await accounts()).join() === 'codex:personal',
    })
    const session = await titan.chat({ text: 'Plan another improvement' })

    expect(session.provider).toBe('codex')

    const both = await freshHome({ agents: SIGNED_IN })
    await until({
      what: 'both agents to be offered',
      check: async () => (await both.accounts()).length === 2,
    })
  },
)
