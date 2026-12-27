// Runs for: apps/server/app
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { othrys as runOthrys, parsed, startOthrys, until, type Othrys } from '../setup/othrys.ts'

const agents = join(
  homedir(),
  'agents',
)

const everyAgent = join(
  homedir(),
  'every-agent',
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

  for (const name of [
    'claude',
    'codex',
    'pi',
  ]) {
    script({
      path: join(
        everyAgent,
        name,
      ),
      body: 'exit 0',
    })
  }
})

const startAtLogin = async ({
  shellFile = '',
  folders = [],
}: {
  shellFile?: string
  // Folders the service already has in its PATH.
  folders?: string[]
} = {}) => {
  vi.stubEnv(
    'OTHRYS_SERVICE_ROLE',
    'application',
  )
  vi.stubEnv(
    'PATH',
    [
      ...folders,
      dirname(process.execPath),
      '/usr/bin',
      '/bin',
    ].join(':'),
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

// A shell that answers only once the test lets it.
const heldShell = () => {
  const go = join(
    homedir(),
    `go-${randomUUID()}`,
  )

  return {
    shellFile: `while [ ! -f "${go}" ]; do sleep 0.05; done`,
    answer: () => writeFileSync(
      go,
      '',
    ),
  }
}

test(
  'a server that misses an agent waits for the login shell, says so on the page, and is ready with the agent',
  async () => {
    const titan = await othrys.titan()
    const port = othrys.port()
    const shell = heldShell()
    const starting = startAtLogin(shell)
    await until({
      what: 'the starting page to say what the server waits for',
      check: async () => {
        const page = await fetch(
          `http://127.0.0.1:${port}/api/startup?scope=${titan.id}`,
          { headers: { authorization: `Bearer ${localToken()}` } },
        ).then(
          response => response.json(),
          () => undefined,
        ) as { waitsFor?: string } | undefined

        return page?.waitsFor === 'your shell to say where your agents are'
      },
    })
    shell.answer()
    await starting

    expect(await missing()).not.toContain('agent-cli')
  },
)

test(
  'a server that finds the agents of its home starts without waiting for the login shell',
  async () => {
    const shell = heldShell()
    await startAtLogin({
      ...shell,
      folders: [everyAgent],
    })
    expect(process.env.PATH).not.toContain(`:${agents}`)
    shell.answer()
    await until({
      what: 'the folders of the shell to be added beside the running server',
      check: () => process.env.PATH?.endsWith(`:${agents}`) === true,
    })
  },
)
