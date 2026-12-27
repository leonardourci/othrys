// Runs for: apps/desktop, apps/server/app, apps/server/setup
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { startDesktop } from '#setup/desktop.ts'
import { CLI, othrys, parsed, until } from '../setup/othrys.ts'

const program = ({
  folder,
  name,
  body,
}: {
  folder: string
  name: string
  body: string
}) => {
  mkdirSync(
    folder,
    { recursive: true },
  )
  const path = join(
    folder,
    name,
  )
  writeFileSync(
    path,
    `#!/bin/sh\n${body}\n`,
    { mode: 0o755 },
  )

  return path
}

const freePort = async () => {
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  const { port } = reservation.address() as { port: number }
  await new Promise<void>(resolve => reservation.close(() => resolve()))

  return port
}

test(
  'the app finds an agent that only the login shell knows, such as one installed with nvm',
  async () => {
    const system = join(
      homedir(),
      'system',
    )
    const nvm = join(
      homedir(),
      '.nvm/versions/node/bin',
    )
    program({
      folder: system,
      name: 'launchctl',
      body: `exec "${process.execPath}" "${join(
        import.meta.dirname,
        '../setup/fixtures/desktop-launchctl.mjs',
      )}" "$@"`,
    })
    program({
      folder: nvm,
      name: 'claude',
      body: 'echo \'{"loggedIn":true}\'',
    })
    vi.stubEnv(
      'SHELL',
      program({
        folder: system,
        name: 'login-shell',
        body: `echo "a greeting from the shell"\nPATH="/usr/bin:/bin:${nvm}" exec /bin/sh -c "$2"`,
      }),
    )
    vi.stubEnv(
      'PATH',
      `${system}:${dirname(process.execPath)}:/usr/bin:/bin`,
    )
    vi.stubEnv(
      'ELECTRON_RUN_AS_NODE',
      '1',
    )
    const started = await startDesktop({
      platform: 'darwin',
      node: process.execPath,
      cli: CLI,
      port: await freePort(),
    })
    onTestFinished(async () => {
      process.kill(
        started.pid,
        'SIGTERM',
      )
      await until({
        what: 'the trial server to exit',
        check: () => {
          try {
            process.kill(
              started.pid,
              0,
            )

            return false
          } catch {
            return true
          }
        },
      })
      vi.unstubAllEnvs()
    })
    const { missing } = parsed(await othrys({
      args: [
        'setup',
        'check',
        '--json',
      ],
      env: process.env,
    }))
    const names = (missing as { name: string }[]).map(({ name }) => name)

    expect(names).toContain('gh')
    expect(names).not.toContain('agent-cli')
    expect(names).not.toContain('agent-login')
  },
)
