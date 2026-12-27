// Runs for: apps/server/app
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { othrys as runOthrys, parsed, startOthrys, until } from '../setup/othrys.ts'

const script = ({
  path,
  body,
}: {
  path: string
  body: string
}) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    `#!/bin/sh\n${body}\n`,
    { mode: 0o755 },
  )
}

test(
  'a server started at login finds an agent installed after its service was set up',
  async () => {
    const shell = join(
      homedir(),
      'login-shell',
    )
    const agents = join(
      homedir(),
      'agents',
    )
    script({
      path: join(
        agents,
        'claude',
      ),
      body: 'echo \'{"loggedIn":true}\'',
    })
    script({
      path: shell,
      body: `PATH="${agents}" exec /bin/sh -c "$2"`,
    })
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    vi.stubEnv(
      'OTHRYS_SERVICE_ROLE',
      'application',
    )
    vi.stubEnv(
      'SHELL',
      shell,
    )
    vi.stubEnv(
      'PATH',
      `${dirname(process.execPath)}:/usr/bin:/bin`,
    )
    const othrys = await startOthrys()
    const titan = await othrys.titan()

    const missing = async () => {
      const checked = parsed(await runOthrys({
        args: [
          'setup',
          'check',
          '--titan',
          titan.id,
          '--json',
        ],
        env: process.env,
      }))

      return (checked.missing as { name: string }[]).map(({ name }) => name)
    }

    await until({
      what: 'the agent of the login shell to be found',
      check: async () => !(await missing()).includes('agent-cli'),
    })
    expect(process.env.PATH?.endsWith(`:${agents}`)).toBe(true)
  },
)
