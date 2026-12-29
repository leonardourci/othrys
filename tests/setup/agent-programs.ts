import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import type { SettingsDocument } from '#settings/file.ts'
import { othrysHome } from '#store/paths.ts'
import type { Othrys } from './othrys.ts'
import { removeScratch } from './scratch.ts'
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

export function writeAcpProgram({
  command,
  flags = [],
  expectedArgs,
}: {
  command: string
  flags?: string[]
  expectedArgs?: readonly string[]
}): void {
  const fixture = join(
    import.meta.dirname,
    'fixtures',
    'acp-agent.mjs',
  )
  const check = expectedArgs ? `[ "$*" = '${expectedArgs.join(' ')}' ] || exit 2\n` : ''
  writeFileSync(
    join(
      agentsFolder(),
      command,
    ),
    `#!/bin/sh\n${check}exec '${process.execPath}' '${fixture}' ${flags.join(' ')} "$@"\n`,
    { mode: 0o755 },
  )
}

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
    whileStopped: () => {
      removeScratch({
        path: join(
          othrysHome(),
          'harness-models.json',
        ),
      })
      editSettings({
        change: ({ document }) => {
          Object.assign(
            document,
            {
              dispatch: undefined,
              accounts: undefined,
            },
          )
          document.global.agents = commands ?? {}

          for (const titan of Object.values(document.titans)) {
            delete titan.accounts
          }
        },
      })
    },
  })
}
