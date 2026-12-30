// Runs for: apps/server/setup, install.sh
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { infoPath } from '#app/server-state.ts'
import { othrys, parsed } from '../setup/othrys.ts'
import { gone } from '../setup/runner-agents.ts'

const SERVICE_MANAGERS = {
  darwin: 'launchctl',
  linux: 'systemctl',
}
const command = join(
  homedir(),
  '.local/bin/othrys',
)
const system = join(
  homedir(),
  'system',
)

afterAll(async () => {
  if (existsSync(infoPath())) {
    const { pid } = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )) as { pid: number }
    process.kill(
      pid,
      'SIGTERM',
    )
    await gone({ pid })
  }
})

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
  'othrys setup gives a computer its command, starts Othrys and says where; again on another Node it does no harm, and it leaves a command of somebody else alone',
  async () => {
    const manager = SERVICE_MANAGERS[process.platform as keyof typeof SERVICE_MANAGERS]
    mkdirSync(system)
    writeFileSync(
      join(
        system,
        manager,
      ),
      `#!/bin/sh\nexec "${process.execPath}" "${join(
        import.meta.dirname,
        `../setup/fixtures/desktop-${manager}.mjs`,
      )}" "$@"\n`,
      { mode: 0o755 },
    )
    const port = await freePort()
    const setup = () => othrys({
      args: [
        'setup',
        '--port',
        String(port),
        '--json',
      ],
      env: {
        ...process.env,
        PATH: `${system}:${dirname(process.execPath)}:/usr/bin:/bin`,
      },
    })
    const first = parsed(await setup())

    expect(first).toMatchObject({
      service: 'installed',
      url: `http://127.0.0.1:${port}/`,
    })
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200)
    expect(execFileSync(
      command,
      ['--version'],
      { encoding: 'utf8' },
    )).toMatch(/\d/)

    const written = readFileSync(
      command,
      'utf8',
    )
    writeFileSync(
      command,
      written.replace(
        process.execPath,
        '/an/older/node',
      ),
    )
    expect(parsed(await setup()).service).toBe('installed')
    expect(readFileSync(
      command,
      'utf8',
    )).toBe(written)

    writeFileSync(
      command,
      'something else',
    )
    const refused = await setup()
    expect(refused.status).not.toBe(0)
    expect(`${refused.stdout}${refused.stderr}`).toContain('Another othrys command is already at')
    expect(readFileSync(
      command,
      'utf8',
    )).toBe('something else')
  },
)
