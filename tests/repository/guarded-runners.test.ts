// Runs for: scripts/trial
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from 'node:net'
import { expect, onTestFailed, onTestFinished, test } from 'vitest'
import { othrys, until } from '../setup/othrys.ts'
import { openPage } from '../setup/page-socket.ts'
import { gone } from '../setup/runner-agents.ts'
import { guardedCopy } from '../../scripts/trial/guarded-copy.ts'

const SCRIPT = join(
  import.meta.dirname,
  '../../scripts/trial/guarded-copy.ts',
)
const BUILD = join(
  import.meta.dirname,
  '../../dist',
)
const COMMAND_TIMEOUT_MS = 20_000
const OPEN_TURNS = 9
const DIAGNOSTIC_LINES = 80

const sourceHome = () => {
  const home = mkdtempSync(join(
    process.env.TMPDIR!,
    'runner-trial-',
  ))
  mkdirSync(join(
    home,
    'titans',
  ))
  writeFileSync(
    join(
      home,
      'home-format.json',
    ),
    '{"version":2}\n',
  )
  writeFileSync(
    join(
      home,
      'settings.json',
    ),
    '{}\n',
  )

  return home
}

const run = ({ args }: { args: string[] }) => spawnSync(
  process.execPath,
  [
    '--conditions=source',
    SCRIPT,
    ...args,
  ],
  {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
  },
)

function signalKnown({
  pid,
  signal,
}: {
  pid: number
  signal: NodeJS.Signals
}): void {
  try {
    process.kill(
      pid,
      signal,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

async function badControl({ copy }: { copy: string }): Promise<{ error?: string }> {
  const socket = connect({
    path: join(
      copy,
      'control.sock',
    ),
    signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
  })

  try {
    return await new Promise((
      resolve,
      reject,
    ) => {
      let input = ''
      socket.on(
        'error',
        reject,
      )
      socket.on(
        'connect',
        () => socket.write(`${JSON.stringify({
          action: 'stop',
          token: 'wrong-token',
        })}\n`),
      )
      socket.on(
        'data',
        chunk => {
          input += String(chunk)

          if (input.includes('\n')) {
            resolve(JSON.parse(input.split('\n')[0]!))
          }
        },
      )
    })
  } finally {
    socket.destroy()
  }
}

test.each([
  { flag: '--serve' },
  { flag: '--restart' },
  { flag: '--stop' },
])(
  '$flag refuses an unmarked source home before changing its files',
  ({ flag }) => {
    const home = sourceHome()
    const entries = readdirSync(
      home,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).sort()
    const args = [
      flag,
      home,
    ]

    if (flag !== '--stop') {
      args.push(
        '--build',
        BUILD,
      )
    }

    if (flag === '--serve') {
      args.push('--runners')
    }

    const result = run({ args })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('not a copy made by trial-guarded-copy')
    expect(readdirSync(
      home,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).sort()).toEqual(entries)
    expect(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    )).toBe('{"version":2}\n')
    expect(readFileSync(
      join(
        home,
        'settings.json',
      ),
      'utf8',
    )).toBe('{}\n')
  },
)

test.runIf(process.platform !== 'darwin')(
  'runner mode refuses to unlock or serve without macOS sandbox-exec',
  () => {
    const home = sourceHome()
    const copy = join(
      process.env.TMPDIR!,
      'runner-guarded-copy',
    )
    guardedCopy({
      home,
      out: copy,
    })
    const marker = join(
      copy,
      'home-format.json',
    )
    const locked = readFileSync(
      marker,
      'utf8',
    )
    const result = run({
      args: [
        '--serve',
        copy,
        '--build',
        BUILD,
        '--runners',
      ],
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Mac|macOS/)
    expect(readFileSync(
      marker,
      'utf8',
    )).toBe(locked)
  },
)

type TrialReady = {
  url: string
  titan: string
  polis: string
  proof: string
}
type Proof = {
  starts: {
    probes: {
      name: string
      outcome: string
    }[]
  }[]
}

const completedRows = ({ path }: { path: string }) => existsSync(path)
  ? readFileSync(
    path,
    'utf8',
  ).split('\n')
    .slice(
      0,
      -1,
    )
    .filter(Boolean)
    .map(line => JSON.parse(line) as {
      text?: string
      input?: string
      pid?: number
      id?: string
    })
  : []

async function startTrial({ copy }: { copy: string }) {
  const child = spawn(
    process.execPath,
    [
      '--conditions=source',
      SCRIPT,
      '--serve',
      copy,
      '--build',
      BUILD,
      '--runners',
    ],
    {
      stdio: [
        'ignore',
        'pipe',
        'pipe',
      ],
    },
  )
  let stdout = ''
  let stderr = ''
  child.stdout.on(
    'data',
    chunk => stdout += String(chunk),
  )
  child.stderr.on(
    'data',
    chunk => stderr += String(chunk),
  )
  onTestFailed(() => {
    const logFolder = join(
      copy,
      'logs',
    )
    const logNames = existsSync(logFolder)
      ? readdirSync(logFolder).filter(name => name.endsWith('.jsonl'))
      : []
    const logs = logNames.map(name => {
      const lines = readFileSync(
        join(
          logFolder,
          name,
        ),
        'utf8',
      ).split('\n')

      return lines.slice(-DIAGNOSTIC_LINES).join('\n')
    })
    console.error(JSON.stringify({
      stdout,
      stderr,
      logs,
      heard: completedRows({
        path: join(
          copy,
          'heard.jsonl',
        ),
      }),
    }))
  })
  const exited = new Promise<void>(resolve => child.once(
    'exit',
    () => resolve(),
  ))
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      run({
        args: [
          '--stop',
          copy,
        ],
      })

      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }
    }

    await exited
  })
  const ready = await until({
    what: 'the guarded runner trial to report its owned browser listener',
    check: () => {
      if (child.exitCode !== null) {
        throw new Error(`Guarded trial exited before ready: ${stderr}`)
      }

      const line = stdout.split('\n').slice(
        0,
        -1,
      )
        .find(entry => entry.startsWith('trial: '))

      return line ? JSON.parse(line.slice('trial: '.length)) as TrialReady : undefined
    },
  })

  const root = new URL(ready.url).origin
  const health = async () => await (await fetch(
    `${root}/health`,
    { headers: { connection: 'close' } },
  )).json() as {
    pid: number
    titans: string[]
    midTurn: boolean
    runners: {
      pid: number
      agents: number
    }[]
  }

  return {
    child,
    exited,
    ready,
    health,
  }
}

test.runIf(process.platform === 'darwin')(
  'the real guard keeps nine stand-in turns across restart, repeats refusal probes and relocks on stop',
  async () => {
    const home = sourceHome()
    const sourceSettings = readFileSync(
      join(
        home,
        'settings.json',
      ),
      'utf8',
    )
    const sourceFormat = readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    )
    const copy = join(
      process.env.TMPDIR!,
      'native-copy',
    )
    guardedCopy({
      home,
      out: copy,
    })
    const {
      child,
      exited,
      ready,
      health,
    } = await startTrial({ copy })
    expect(ready.proof.startsWith(`${copy}/`)).toBe(true)
    const first = await health()
    expect(first.titans).toContain(ready.titan)
    const page = await openPage({
      port: Number(new URL(ready.url).port),
      titanId: ready.titan,
      token: readFileSync(
        join(
          copy,
          'token',
        ),
        'utf8',
      ).trim(),
    })
    onTestFinished(() => page.close())
    const titans = [ready.titan]

    for (let i = 1; i < OPEN_TURNS; i++) {
      const id = `${ready.titan}-${i}`
      const answer = await page.send({
        name: 'titan',
        args: [
          'create',
          id,
          '--polis',
          ready.polis,
          '--helper',
          'off',
        ],
      })
      expect(answer.type).toBe('receipt')
      titans.push(id)
    }

    const texts = titans.map(id => `Guarded ${id} [hold:native-release]`)
    const sends = await Promise.all(titans.map((
      id,
      i,
    ) => othrys({
      args: [
        'send',
        '--titan',
        id,
        '--text',
        texts[i]!,
        '--json',
      ],
      env: {
        ...process.env,
        OTHRYS_HOME: copy,
      },
    })))

    for (const sent of sends) {
      expect(sent.stderr).toBe('')
      expect(sent.status).toBe(0)
    }

    const heard = () => completedRows({
      path: join(
        copy,
        'heard.jsonl',
      ),
    })
    const finished = () => completedRows({
      path: join(
        copy,
        'finished-native.jsonl',
      ),
    })
    const matchingFinished = () => finished().filter(row =>
      texts.some(text => row.text?.includes(text)))
    await until({
      what: 'nine open stand-in turns',
      check: () => texts.every(text => heard().some(row => row.input?.includes(text))),
    })
    const running = await health()
    expect(running.runners.reduce(
      (
        count,
        runner,
      ) => count + runner.agents,
      0,
    )).toBe(OPEN_TURNS)
    expect(matchingFinished()).toHaveLength(0)
    const settings = readFileSync(
      join(
        copy,
        'settings.json',
      ),
      'utf8',
    )
    expect((await badControl({ copy })).error).toContain('invalid trial control token')
    const incompatible = mkdtempSync(join(
      process.env.TMPDIR!,
      'old-build-',
    ))
    mkdirSync(join(
      incompatible,
      'cli',
    ))
    writeFileSync(
      join(
        incompatible,
        'cli',
        'othrys.js',
      ),
      "console.log('serve --port <port>')\n",
    )
    const refused = run({
      args: [
        '--restart',
        copy,
        '--build',
        incompatible,
      ],
    })
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain('does not support guarded runner Unix transports')
    expect((await health()).pid).toBe(first.pid)
    const preservedPids = (await health()).runners.map(runner => runner.pid)
    expect(preservedPids).toEqual(running.runners.map(runner => runner.pid))
    expect(JSON.parse(readFileSync(
      ready.proof,
      'utf8',
    )).starts).toHaveLength(1)
    expect(readFileSync(
      join(
        copy,
        'settings.json',
      ),
      'utf8',
    )).toBe(settings)
    expect(matchingFinished()).toHaveLength(0)
    const restarted = run({
      args: [
        '--restart',
        copy,
        '--build',
        BUILD,
      ],
    })
    expect(restarted.stderr).toBe('')
    expect(restarted.status).toBe(0)
    const next = await health()
    expect(next.pid).not.toBe(first.pid)
    const runnerPids = running.runners.map(runner => runner.pid)
    expect(next.runners.map(runner => runner.pid)).toEqual(runnerPids)
    expect(readFileSync(
      join(
        copy,
        'settings.json',
      ),
      'utf8',
    )).toBe(settings)
    expect(matchingFinished()).toHaveLength(0)
    const proof = JSON.parse(readFileSync(
      ready.proof,
      'utf8',
    )) as Proof
    expect(proof.starts).toHaveLength(2)

    for (const start of proof.starts) {
      const outcomes = start.probes.map(({
        name,
        outcome,
      }) => ({
        name,
        outcome,
      }))
      expect(outcomes).toEqual(expect.arrayContaining([
        {
          name: 'own-unix',
          outcome: 'OK',
        },
        {
          name: 'late-outside-listener',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'outside-unix',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'outside-unix-alias',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'own-browser-listener',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'live-server',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'public-address',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'source-write',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
        {
          name: 'outside-signal',
          outcome: expect.stringMatching(/^(EPERM|EACCES)$/),
        },
      ]))
    }

    writeFileSync(
      join(
        copy,
        'native-release',
      ),
      '',
    )
    await until({
      what: 'all nine held turns to finish',
      check: () => texts.every(text => finished().some(row => row.text?.includes(text))),
    })
    await until({
      what: 'the restarted app to consume all completions',
      check: async () => !(await health()).midTurn,
    })

    for (const titan of titans) {
      await until({
        what: `one saved completion for ${titan}`,
        check: () => completedRows({
          path: join(
            copy,
            'titans',
            titan,
            'activity.log',
          ),
        })
          .filter(row => row.id?.endsWith(':completed')).length === 1,
      })
    }

    for (const text of texts) {
      expect(heard().filter(row => row.input?.includes(text))).toHaveLength(1)
      expect(finished().filter(row => row.text?.includes(text))).toHaveLength(1)
    }

    const agentPids = [
      ...new Set(heard()
        .filter(row => texts.some(text => row.input?.includes(text)))
        .flatMap(row => row.pid === undefined ? [] : [row.pid])),
    ]
    expect(agentPids.length).toBeGreaterThan(0)

    page.close()
    const stopped = run({
      args: [
        '--stop',
        copy,
      ],
    })
    expect(stopped.stderr).toBe('')
    expect(stopped.status).toBe(0)
    await exited
    expect(child.exitCode).toBe(0)
    await Promise.all(runnerPids.map(pid => gone({ pid })))
    await Promise.all(agentPids.map(pid => gone({ pid })))
    expect(JSON.parse(readFileSync(
      join(
        copy,
        'home-format.json',
      ),
      'utf8',
    )).version).toBe(Number.MAX_SAFE_INTEGER)
    expect(run({
      args: [
        '--stop',
        copy,
      ],
    }).status).toBe(0)
    expect(readFileSync(
      join(
        home,
        'settings.json',
      ),
      'utf8',
    )).toBe(sourceSettings)
    expect(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    )).toBe(sourceFormat)
  },
)

test.runIf(process.platform === 'darwin')(
  'a guard that allows a later outside listener refuses the server and relocks the copy',
  () => {
    const home = sourceHome()
    const copy = join(
      process.env.TMPDIR!,
      'ineffective-copy',
    )
    guardedCopy({
      home,
      out: copy,
    })
    const build = mkdtempSync(join(
      process.env.TMPDIR!,
      'probe-build-',
    ))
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
      `
const { writeFileSync } = require('node:fs')
if (process.argv.includes('--help')) console.log('serve --http-socket <path>')
else writeFileSync(process.env.OTHRYS_HOME + '/server-ran', 'unsafe')
`,
    )
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        join(
          import.meta.dirname,
          '../setup/fixtures/ineffective-runner-guard.mjs',
        ),
        copy,
        build,
      ],
      {
        encoding: 'utf8',
        timeout: COMMAND_TIMEOUT_MS,
      },
    )
    onTestFailed(() => console.error(JSON.stringify({
      status: result.status,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
    })))
    expect(result.status).toBe(1)
    expect(result.signal).toBe(null)
    expect(result.stderr).toContain('guard refused startup: late-outside-listener returned OK')
    expect(existsSync(join(
      copy,
      'server-ran',
    ))).toBe(false)
    expect(JSON.parse(readFileSync(
      join(
        copy,
        'home-format.json',
      ),
      'utf8',
    )).version)
      .toBe(Number.MAX_SAFE_INTEGER)
    expect(existsSync(join(
      copy,
      'guard-bin',
      'runner-trial.lock',
    ))).toBe(false)
  },
)

test.runIf(process.platform === 'darwin')(
  'a failure after taking the lease removes only that lease, and a held lease is left alone',
  () => {
    const parent = mkdtempSync(join(
      process.env.TMPDIR!,
      'ro-',
    ))
    const copy = join(
      parent,
      'c',
    )
    guardedCopy({
      home: sourceHome(),
      out: copy,
    })
    const build = mkdtempSync(join(
      process.env.TMPDIR!,
      'lease-build-',
    ))
    const lease = join(
      copy,
      'guard-bin',
      'runner-trial.lock',
    )
    const state = join(
      copy,
      'guard-bin',
      'runner-trial.json',
    )
    const format = () => JSON.parse(readFileSync(
      join(
        copy,
        'home-format.json',
      ),
      'utf8',
    )).version
    const serve = () => run({
      args: [
        '--serve',
        copy,
        '--build',
        build,
        '--runners',
      ],
    })

    try {
      chmodSync(
        parent,
        0o555,
      )
      const early = serve()
      expect(early.status).toBe(1)
      expect(early.stderr).toContain('EACCES')
    } finally {
      chmodSync(
        parent,
        0o755,
      )
    }

    expect(existsSync(lease)).toBe(false)
    expect(existsSync(state)).toBe(false)
    expect(format()).toBe(Number.MAX_SAFE_INTEGER)
    expect(readdirSync(parent)).toEqual(['c'])

    writeFileSync(
      lease,
      'another trial',
    )
    writeFileSync(
      state,
      'another state',
    )
    const held = serve()
    expect(held.status).toBe(1)
    expect(held.stderr).toContain('EEXIST')
    expect(readFileSync(
      lease,
      'utf8',
    )).toBe('another trial')
    expect(readFileSync(
      state,
      'utf8',
    )).toBe('another state')
  },
)

test(
  'ambiguous trial actions and incomplete runner calls print usage before touching a home',
  () => {
    const home = sourceHome()
    const before = readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    )

    for (const args of [
      [
        '--serve',
        home,
        '--stop',
        home,
        '--build',
        BUILD,
      ],
      [
        '--restart',
        home,
        '--stop',
        home,
        '--build',
        BUILD,
      ],
      ['--runners'],
      [
        '--stop',
        home,
        '--build',
        BUILD,
      ],
    ]) {
      const result = run({ args })
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('usage: trial-guarded-copy')
      expect(readFileSync(
        join(
          home,
          'home-format.json',
        ),
        'utf8',
      )).toBe(before)
      expect(existsSync(join(
        home,
        'guard-bin',
      ))).toBe(false)
    }

    expect(run({ args: ['--help'] }).status).toBe(0)
  },
)

test.runIf(process.platform === 'darwin').each([
  { mode: 'crashed-app' },
  { mode: 'stopped-app' },
  { mode: 'killed-supervisor' },
  { mode: 'failed-restart' },
] as const)(
  '$mode keeps cleanup honest and never permits a second trial over live processes',
  async ({ mode }) => {
    const home = sourceHome()
    const copy = join(
      process.env.TMPDIR!,
      `failure-${mode}`,
    )
    guardedCopy({
      home,
      out: copy,
    })
    const {
      child,
      exited,
      ready,
      health,
    } = await startTrial({ copy })
    const first = await health()
    const text = 'Failure cleanup [hold:failure-release]'
    const sent = await othrys({
      args: [
        'send',
        '--titan',
        ready.titan,
        '--text',
        text,
        '--json',
      ],
      env: {
        ...process.env,
        OTHRYS_HOME: copy,
      },
    })
    expect(
      sent.status,
      sent.stderr,
    ).toBe(0)
    const agent = await until({
      what: 'the cleanup stand-in to hold its turn',
      check: () => completedRows({
        path: join(
          copy,
          'heard.jsonl',
        ),
      }).find(row => row.input?.includes(text)),
    })
    expect(Number.isSafeInteger(agent.pid)).toBe(true)
    const running = await health()
    const runnerPids = running.runners.map(runner => runner.pid)
    expect(runnerPids.length).toBeGreaterThan(0)

    try {
      if (mode === 'killed-supervisor') {
        const statePath = join(
          copy,
          'guard-bin',
          'runner-trial.json',
        )
        const state = JSON.parse(readFileSync(
          statePath,
          'utf8',
        )) as { supervisorPid: number }
        expect(Number.isSafeInteger(state.supervisorPid)).toBe(true)
        process.kill(
          state.supervisorPid,
          'SIGKILL',
        )
        await until({
          what: 'the launcher to retain failed-cleanup evidence and relock',
          check: () => JSON.parse(readFileSync(
            statePath,
            'utf8',
          )).error
            && JSON.parse(readFileSync(
              join(
                copy,
                'home-format.json',
              ),
              'utf8',
            )).version === Number.MAX_SAFE_INTEGER,
        })
        expect(existsSync(join(
          copy,
          'guard-bin',
          'runner-trial.lock',
        ))).toBe(true)
        const refused = run({
          args: [
            '--stop',
            copy,
          ],
        })
        expect(refused.status).not.toBe(0)
        expect(refused.stderr).toContain('without confirming cleanup')
        expect(run({
          args: [
            '--serve',
            copy,
            '--build',
            BUILD,
            '--runners',
          ],
        }).status).not.toBe(0)
        const listener = spawnSync(
          '/usr/sbin/lsof',
          [
            '-nP',
            `-iTCP:${new URL(ready.url).port}`,
            '-sTCP:LISTEN',
            '-Fp',
          ],
          {
            encoding: 'utf8',
            timeout: COMMAND_TIMEOUT_MS,
          },
        )
        expect(listener.stdout.split('\n')).toContain(`p${child.pid}`)
        expect(child.exitCode).toBe(null)
      } else {
        let stopped: ReturnType<typeof run>

        if (mode === 'failed-restart') {
          const broken = mkdtempSync(join(
            process.env.TMPDIR!,
            'broken-build-',
          ))
          mkdirSync(join(
            broken,
            'cli',
          ))
          writeFileSync(
            join(
              broken,
              'cli',
              'othrys.js',
            ),
            "if (process.argv.includes('--help')) console.log('serve --http-socket'); else process.exit(7)\n",
          )
          stopped = run({
            args: [
              '--restart',
              copy,
              '--build',
              broken,
            ],
          })
          expect(stopped.status).not.toBe(0)
          expect(stopped.stderr).toContain('trial server exited before ready')
        } else {
          process.kill(
            first.pid,
            mode === 'crashed-app' ? 'SIGKILL' : 'SIGSTOP',
          )

          if (mode === 'crashed-app') {
            await gone({ pid: first.pid })
          }

          stopped = run({
            args: [
              '--stop',
              copy,
            ],
          })

          if (mode === 'stopped-app') {
            expect(stopped.status).not.toBe(0)
            expect(stopped.stderr).toContain('did not stop gracefully')
          } else {
            expect(
              stopped.status,
              stopped.stderr,
            ).toBe(0)
          }
        }

        await exited
        expect(child.exitCode).toBe(mode === 'crashed-app' ? 0 : 1)
        await Promise.all(runnerPids.map(pid => gone({ pid })))
        await gone({ pid: agent.pid! })
        expect(JSON.parse(readFileSync(
          join(
            copy,
            'home-format.json',
          ),
          'utf8',
        )).version).toBe(Number.MAX_SAFE_INTEGER)
        expect(run({
          args: [
            '--stop',
            copy,
          ],
        }).status).toBe(0)
      }
    } finally {
      for (const pid of [
        first.pid,
        ...runnerPids,
        agent.pid!,
      ]) {
        signalKnown({
          pid,
          signal: 'SIGCONT',
        })
        signalKnown({
          pid,
          signal: 'SIGTERM',
        })
      }

      await Promise.all([
        first.pid,
        ...runnerPids,
        agent.pid!,
      ].map(pid => gone({ pid })))

      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }

      await exited
    }
  },
)
