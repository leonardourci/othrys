import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import type { SettingsDocument } from '#settings/file.ts'
import type { Othrys } from './othrys.ts'
import { editSettings } from './settings-file.ts'

type AgentPrograms = Partial<Record<'claude' | 'codex' | 'pi', string>>

export const SIGNED_IN = {
  claude: 'echo \'{"loggedIn":true}\'',
  codex: 'echo "Logged in"',
}
export const SIGNED_OUT = {
  claude: 'echo \'{"loggedIn":false}\'; exit 1',
  codex: 'echo "Not logged in"; exit 1',
}
const LOGIN_FOLDERS = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  pi: 'PI_CODING_AGENT_DIR',
}

const agentsFolder = () => join(
  homedir(),
  'agents',
)

export const writeAgentProgram = ({
  harness,
  body,
}: {
  harness: keyof AgentPrograms
  body: string
}) => writeFileSync(
  join(
    agentsFolder(),
    harness,
  ),
  `#!/bin/sh\n${body}\n`,
  { mode: 0o755 },
)

export async function restartUnsavedHomeWithOnly({
  othrys,
  agents,
  commands,
}: {
  othrys: Othrys
  agents: AgentPrograms
  commands?: SettingsDocument['global']['agents']
}): Promise<void> {
  const bin = agentsFolder()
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

  for (const harness of [
    'claude',
    'codex',
    'pi',
  ] as const) {
    const body = agents[harness]

    if (body === undefined) {
      vi.stubEnv(
        LOGIN_FOLDERS[harness],
        join(
          homedir(),
          `never-used-${harness}`,
        ),
      )
      continue
    }

    writeAgentProgram({
      harness,
      body,
    })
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
        document.global.agents = commands ?? {}
      },
    }),
  })
}
