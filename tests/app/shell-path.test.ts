// Runs for: apps/server/app
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { othrys as runOthrys, parsed, startOthrys, until, type Othrys } from '../setup/othrys.ts'

const agents = join(
  homedir(),
  'agents',
)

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

  return path
}

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
  script({
    path: join(
      agents,
      'claude',
    ),
    body: 'echo \'{"loggedIn":true}\'',
  })
})

// Restarts the server the way a login service starts it: a short PATH, and a shell whose files run these lines first.
const startAtLogin = async ({ shellFile = '' }: { shellFile?: string } = {}) => {
  vi.stubEnv(
    'OTHRYS_SERVICE_ROLE',
    'application',
  )
  vi.stubEnv(
    'PATH',
    `${dirname(process.execPath)}:/usr/bin:/bin`,
  )
  vi.stubEnv(
    'SHELL',
    script({
      path: join(
        homedir(),
        'login-shell',
      ),
      body: `${shellFile}\nPATH="${agents}" exec /bin/sh -c "$2"`,
    }),
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  await othrys.restart()
}

const missing = async () => {
  const checked = parsed(await runOthrys({
    args: [
      'setup',
      'check',
      '--json',
    ],
    env: process.env,
  }))

  return (checked.missing as { name: string }[]).map(({ name }) => name)
}

test(
  'a server started at login knows the agents of the login shell once it is ready, after its own folders',
  async () => {
    await startAtLogin()

    expect(await missing()).not.toContain('agent-cli')
    expect(process.env.PATH?.endsWith(`:${agents}`)).toBe(true)
  },
)

test(
  'a shell file that asks a question gets no answer and holds nothing up',
  async () => {
    await startAtLogin({ shellFile: 'printf "Update now? "\nread answer' })

    expect(await missing()).not.toContain('agent-cli')
  },
)

test(
  'a program that a shell file starts in the background does not stay behind',
  async () => {
    const started = join(
      homedir(),
      'background-pid',
    )
    await startAtLogin({ shellFile: `sleep 600 &\necho $! > "${started}"` })

    expect(await missing()).not.toContain('agent-cli')
    const pid = Number(readFileSync(
      started,
      'utf8',
    ))
    await until({
      what: 'the background program to end',
      check: () => {
        try {
          process.kill(
            pid,
            0,
          )

          return false
        } catch {
          return true
        }
      },
    })
  },
)

test(
  'the server is not ready until the login shell has answered, so a first message waits for its agent',
  async () => {
    const asked = join(
      homedir(),
      'asked',
    )
    const go = join(
      homedir(),
      'go',
    )
    const port = othrys.port()
    const starting = startAtLogin({ shellFile: `touch "${asked}"\nwhile [ ! -f "${go}" ]; do sleep 0.05; done` })
    await until({
      what: 'the starting server to ask the shell and answer pages',
      check: async () => {
        const health = await fetch(`http://127.0.0.1:${port}/health`).then(
          response => response.json(),
          () => undefined,
        ) as { ready?: boolean } | undefined

        return existsSync(asked) && health?.ready === false
      },
    })
    writeFileSync(
      go,
      '',
    )
    await starting

    expect(await missing()).not.toContain('agent-cli')
  },
)
