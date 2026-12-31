// Runs for: scripts/trial
import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { HARNESSES } from '#agents/providers.ts'
import { guardedCopy } from '../../scripts/trial/guarded-copy.ts'
import { serveGuardedCopy } from '../../scripts/trial/guarded-serve.ts'

const folder = () => mkdtempSync(join(
  tmpdir(),
  'othrys-guarded-',
))

afterEach(() => vi.unstubAllEnvs())

test(
  'a guarded copy leaves out what starts or reaches outside the home, hides every Titan and blocks the agent commands',
  () => {
    const source = folder()
    const out = join(
      folder(),
      'copy',
    )

    for (const dir of [
      'titans/a',
      'copies/x',
      'runtime/tasks',
      'documents/logs',
      'notifications',
    ]) {
      mkdirSync(
        join(
          source,
          dir,
        ),
        { recursive: true },
      )
    }

    for (const [
      file,
      text,
    ] of Object.entries({
        'home-format.json': '{"version":2}',
        token: 'real-token',
        'server.sock': '',
        'titans/a/titan.log': '{"n":1}\n',
        'titans/a/server.sock': '',
        'titans/a/children.json': '{"pid":123}',
        'titans/.DS_Store': '',
        'copies/x/file': 'x',
        'documents/logs/note': 'kept',
        'notifications/state.json': '{"devices":{"made-up-device":{}},"vapid":{"privateKey":"made-up-key"}}',
        'settings.json': JSON.stringify({
          global: { hiddenTitans: [] },
          projects: { shop: { merge: 'auto' } },
        }),
      })) {
      writeFileSync(
        join(
          source,
          file,
        ),
        text,
      )
    }

    const {
      bin,
      blocked,
    } = guardedCopy({
      home: source,
      out,
    })

    expect(existsSync(join(
      out,
      'titans/a/titan.log',
    ))).toBe(true)
    expect(existsSync(join(
      out,
      'documents/logs/note',
    ))).toBe(true)

    for (const left of [
      'server.sock',
      'titans/a/server.sock',
      'titans/a/children.json',
      'copies',
      'runtime',
      'notifications',
    ]) {
      expect(existsSync(join(
        out,
        left,
      ))).toBe(false)
    }

    expect(readFileSync(
      join(
        out,
        'token',
      ),
      'utf8',
    )).not.toContain('real-token')
    expect(JSON.parse(readFileSync(
      join(
        out,
        'settings.json',
      ),
      'utf8',
    ))).toMatchObject({
      global: { hiddenTitans: ['a'] },
      projects: { shop: { merge: 'owner' } },
    })

    const run = spawnSync(
      join(
        bin,
        'claude',
      ),
      [
        '--resume',
        'x',
      ],
    )
    expect(run.status).toBe(1)
    expect(spawnSync(
      join(
        bin,
        'osascript',
      ),
      ['typing'],
    ).status).toBe(1)
    expect(readFileSync(
      blocked,
      'utf8',
    )).toBe('claude --resume x\nosascript typing\n')
    expect(spawnSync(
      join(
        bin,
        'git',
      ),
      [
        'push',
        'origin',
      ],
      { cwd: source },
    ).status).toBe(1)
    expect(spawnSync(
      join(
        bin,
        'git',
      ),
      [
        '-C',
        source,
        '-c',
        'core.hooksPath=/dev/null',
        'fetch',
        'origin',
      ],
    ).status).toBe(1)
    expect(readFileSync(
      blocked,
      'utf8',
    )).toContain(`git -C ${source} -c core.hooksPath=/dev/null fetch origin\n`)
    expect(spawnSync(
      join(
        bin,
        'git',
      ),
      [
        'ls-remote',
        'origin',
      ],
      { cwd: source },
    ).status).toBe(1)
    expect(execFileSync(
      join(
        bin,
        'git',
      ),
      ['--version'],
      { encoding: 'utf8' },
    )).toContain('git version')
    expect(() => guardedCopy({
      home: source,
      out,
    })).toThrow(/not empty/)
    expect(() => guardedCopy({
      home: source,
      out: join(
        source,
        'trial',
      ),
    })).toThrow()
    expect(existsSync(join(
      source,
      'trial',
    ))).toBe(false)
    expect(() => guardedCopy({
      home: folder(),
      out: join(
        folder(),
        'copy',
      ),
    })).toThrow(/not an Othrys home/)
  },
)

test(
  'a home is copied whatever its own folder is named',
  () => {
    const source = join(
      folder(),
      'sandbox-home',
    )
    const out = join(
      folder(),
      'copy',
    )
    mkdirSync(source)
    writeFileSync(
      join(
        source,
        'home-format.json',
      ),
      '{"version":2}',
    )

    guardedCopy({
      home: source,
      out,
    })

    expect(existsSync(join(
      out,
      'home-format.json',
    ))).toBe(true)
  },
)

test(
  'no agent Othrys can start runs from a guarded copy, wherever its command is',
  () => {
    const source = folder()
    mkdirSync(join(
      source,
      'titans',
    ))
    const ran = join(
      source,
      'agent-ran',
    )
    const local = join(
      source,
      'local-agent',
    )
    writeFileSync(
      local,
      `#!/bin/sh\ntouch '${ran}'\n`,
      { mode: 0o755 },
    )

    for (const harness of HARNESSES.filter(harness => harness !== 'agent')) {
      writeFileSync(
        join(
          source,
          harness,
        ),
        '#!/bin/sh\nexit 0\n',
        { mode: 0o755 },
      )
    }

    writeFileSync(
      join(
        source,
        'home-format.json',
      ),
      '{"version":2}',
    )
    writeFileSync(
      join(
        source,
        'settings.json',
      ),
      JSON.stringify({
        global: {
          agents: {
            local: {
              label: 'Local agent',
              command: [
                local,
                '--print',
              ],
              models: ['default'],
            },
          },
        },
      }),
    )
    const out = join(
      folder(),
      'copy',
    )
    const {
      bin,
      blocked,
    } = guardedCopy({
      home: source,
      out,
    })
    const { agents } = JSON.parse(readFileSync(
      join(
        out,
        'settings.json',
      ),
      'utf8',
    )).global as { agents: { local: { command: string[] } } }
    expect(agents.local.command).toEqual([
      join(
        bin,
        'agent',
      ),
      '--print',
    ])
    const commands = [
      ...HARNESSES.filter(harness => harness !== 'agent').map(harness => [harness]),
      agents.local.command,
    ]

    for (const [
      command = '',
      ...args
    ] of commands) {
      expect(
        spawnSync(
          command,
          args,
          {
            env: {
              ...process.env,
              PATH: `${bin}:${source}`,
            },
          },
        ).status,
        command,
      ).toBe(1)
    }

    expect(readFileSync(
      blocked,
      'utf8',
    )).toBe(`${commands.map(([
      command,
      ...args
    ]) => `${command === agents.local.command[0] ? 'agent' : command} ${args.join(' ')}`).join('\n')}\n`)
    expect(existsSync(ran)).toBe(false)
  },
)

test(
  'only the guarded serve starts a server on a guarded copy, and it locks the copy again afterwards',
  async () => {
    const source = folder()
    writeFileSync(
      join(
        source,
        'home-format.json',
      ),
      '{"version":2,"kept":true}',
    )
    const copy = join(
      folder(),
      'copy',
    )
    guardedCopy({
      home: source,
      out: copy,
    })

    const plainServe = () => spawnSync(
      process.execPath,
      [
        '--conditions=source',
        join(
          import.meta.dirname,
          '..',
          '..',
          'apps',
          'server',
          'cli',
          'othrys.ts',
        ),
        'serve',
        '--port',
        '0',
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          OTHRYS_HOME: copy,
        },
      },
    )
    const refused = plainServe()
    expect(refused.status).not.toBe(0)
    expect(refused.stdout + refused.stderr).toContain('HOME_FORMAT_NEWER')

    const build = folder()
    mkdirSync(join(
      build,
      'cli',
    ))
    writeFileSync(
      join(
        build,
        'cli',
        'othrys.js',
      ),
      `const { readFileSync, writeFileSync } = require('node:fs')
const home = process.env.OTHRYS_HOME
writeFileSync(home + '/seen.json', JSON.stringify({
  args: process.argv.slice(2),
  format: JSON.parse(readFileSync(home + '/home-format.json', 'utf8')),
  othrys: Object.keys(process.env).filter(name => name.startsWith('OTHRYS_')),
}))
process.exit(3)
`,
    )
    vi.stubEnv(
      'OTHRYS_TASK',
      'a-real-task',
    )

    expect(await serveGuardedCopy({
      copy,
      build,
      box: () => [],
    })).toBe(3)
    expect(JSON.parse(readFileSync(
      join(
        copy,
        'seen.json',
      ),
      'utf8',
    ))).toEqual({
      args: [
        'serve',
        '--port',
        '0',
      ],
      format: {
        version: 2,
        kept: true,
      },
      othrys: ['OTHRYS_HOME'],
    })
    const refusedAgain = plainServe()
    expect(refusedAgain.stdout + refusedAgain.stderr).toContain('HOME_FORMAT_NEWER')
    await expect(serveGuardedCopy({
      copy: source,
      build,
      box: () => [],
    })).rejects.toThrow(/not a copy made by trial-guarded-copy/)
  },
)

test(
  'a guarded copy is locked again when its server cannot start',
  async () => {
    const source = folder()
    writeFileSync(
      join(
        source,
        'home-format.json',
      ),
      '{"version":2}',
    )
    const copy = join(
      folder(),
      'copy',
    )
    guardedCopy({
      home: source,
      out: copy,
    })
    const build = folder()

    await expect(serveGuardedCopy({
      copy,
      build,
      box: () => [
        join(
          build,
          'no-such-sandbox',
        ),
      ],
    })).rejects.toThrow(/ENOENT/)
    expect(JSON.parse(readFileSync(
      join(
        copy,
        'home-format.json',
      ),
      'utf8',
    )).version).toBeGreaterThan(2)
  },
)

test(
  'a guarded copy skips a live computer driver socket',
  async () => {
    const source = folder()
    const destination = folder()
    const out = join(
      destination,
      'copy',
    )
    const socket = createServer()

    try {
      writeFileSync(
        join(
          source,
          'home-format.json',
        ),
        '{"version":2}',
      )
      const computer = join(
        source,
        'computer',
        '1',
      )
      mkdirSync(
        computer,
        { recursive: true },
      )
      const socketPath = join(
        computer,
        'driver.sock',
      )
      await new Promise<void>((
        resolve,
        reject,
      ) => {
        socket.once(
          'error',
          reject,
        )
        socket.listen(
          socketPath,
          resolve,
        )
      })
      guardedCopy({
        home: source,
        out,
      })
      expect(existsSync(join(
        out,
        'computer',
        '1',
        'driver.sock',
      ))).toBe(false)
      expect(existsSync(join(
        out,
        'home-format.json',
      ))).toBe(true)
    } finally {
      await new Promise<void>(resolve => socket.close(() => resolve()))
      rmSync(
        source,
        {
          recursive: true,
          force: true,
        },
      )
      rmSync(
        destination,
        {
          recursive: true,
          force: true,
        },
      )
    }
  },
)
