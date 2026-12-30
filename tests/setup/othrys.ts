import type { ReminderScheduler } from '#tasks/reminder-scheduler.ts'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serverOperation } from './operations.ts'
import { afterAll, TestRunner } from 'vitest'
import { startServer } from '#app/server-daemon.ts'
import { closeNativeHomes } from '#store/native-home.ts'
import { othrysHome } from '#store/paths.ts'
import type { KeepAwakeHost } from '#hypnos/keep-awake.ts'
import type { RunningServer } from '#connection/server-transport.ts'
import { saveDispatch } from '#accounts/dispatch-config.ts'
import { fakeClaude, fakeCodex, type AgentSession } from './agents.ts'
import { until, WAIT_MS } from './until.ts'
import { removeScratch } from './scratch.ts'
import { openPage } from './page-socket.ts'
import { openHomePage } from './home-page.ts'
import { fakePi } from './fake-pi.ts'

const testServerStops: (() => Promise<void>)[] = []

afterAll(async () => {
  const errors: unknown[] = []

  for (const stop of testServerStops.reverse()) {
    try {
      await stop()
    } catch (error) {
      errors.push(error)
    }
  }

  if (errors.length) {
    throw new AggregateError(
      errors,
      'Could not stop every test server',
    )
  }
})

export { until, openPage }

export type { AgentSession }

export const CLI = join(
  import.meta.dirname,
  '..',
  '..',
  'dist',
  'cli',
  'othrys.js',
)
export interface Run {
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

export function othrys({
  args,
  env,
  input,
}: {
  args: string[]
  env: NodeJS.ProcessEnv
  input?: string
}): Promise<Run> {
  return new Promise((
    resolve,
    reject,
  ) => {
    const child = spawn(
      process.execPath,
      [
        CLI,
        ...args,
      ],
      {
        env,
        timeout: WAIT_MS,
      },
    )
    child.stdin.end(input)
    let stdout = ''
    let stderr = ''
    child.stdout.on(
      'data',
      data => stdout += String(data),
    )
    child.stderr.on(
      'data',
      data => stderr += String(data),
    )
    child.once(
      'error',
      reject,
    )
    child.once(
      'close',
      (
        status,
        signal,
      ) => resolve({
        status,
        signal,
        stdout,
        stderr,
      }),
    )
  })
}

const EXPLICIT_START_FLAGS = [
  '--level',
  '--harness',
  '--account',
  '--model',
  '--via',
  '--command',
]

function withTestLevel({ args }: { args: string[] }): string[] {
  const [
    command,
    action,
  ] = args
  const waits = [
    '--no-start',
    '--hold',
    '--on',
  ].some(flag => args.includes(flag))
  const starts = command === 'task' && (action === 'start' || (action === 'create' && !waits))

  const explicit = EXPLICIT_START_FLAGS.some(flag => args.some(arg => arg === flag || arg.startsWith(`${flag}=`)))

  return starts && !explicit ? [
    ...args,
    '--level',
    'medium',
  ] : args
}

export const operation = async ({
  args,
  env,
  input,
}: {
  args: string[]
  env: NodeJS.ProcessEnv
  input?: string
}): Promise<Run> => {
  const options = {
    args,
    env,
    input,
  }

  if ([
    'setup',
    'serve',
  ].includes(options.args[0] ?? '')) {
    const result = await othrys({
      ...options,
      args: [
        ...options.args,
        '--json',
      ],
    })

    return {
      ...result,
      stdout: result.stdout || result.stderr,
    }
  }

  if (options.args.includes('--help')) {
    return othrys(options)
  }

  return serverOperation(options)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- every command prints its own shape.
export type Output = Record<string, any>

export const parsed = ({ stdout }: { stdout: string }): Output =>
  JSON.parse(stdout.trimEnd()) as Output

// The owner's terminal: no agent identity.
const ownerEnv = () => {
  const env = { ...process.env }

  for (const name of [
    'OTHRYS_ACTOR',
    'OTHRYS_TASK',
    'OTHRYS_TITAN',
    'OTHRYS_ACTOR',
    'OTHRYS_TASK',
    'OTHRYS_TITAN',
  ]) {
    delete env[name]
  }

  return env
}

function fakeLogins({ root }: { root: string }) {
  const bin = join(
    root,
    'bin',
  )
  const claude = join(
    root,
    'claude-login',
  )
  const codex = join(
    root,
    'codex-login',
  )

  for (const folder of [
    bin,
    claude,
    codex,
  ]) {
    mkdirSync(
      folder,
      { recursive: true },
    )
  }

  const quota = join(
    bin,
    'quota-axi',
  )
  writeFileSync(
    quota,
    `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
if (process.argv[2] === 'update') {
  const old = ${JSON.stringify(join(
    root,
    'quota-axi-old',
  ))}
  const stuck = existsSync(old) && readFileSync(old, 'utf8') === 'stuck'
  if (process.argv[3] === '--check') {
    console.log(existsSync(old)
      ? 'update:\\n  package: quota-axi\\n  current: 0.1.74\\n  latest: 0.1.75\\n  available: true\\nhelp[1]: Run \`quota-axi update\` to upgrade'
      : 'update:\\n  package: quota-axi\\n  current: 0.1.75\\n  latest: 0.1.75\\n  available: false')
  } else if (stuck) {
    console.log('error: Failed to upgrade quota-axi\\ncode: UPDATE_ERROR\\nhelp[1]: Run \`npm install -g quota-axi@latest\` manually')
    process.exit(1)
  } else {
    rmSync(old, { force: true })
    console.log('update: quota-axi upgraded 0.1.74 -> 0.1.75\\ncommand: npm install -g quota-axi@latest')
  }
  process.exit(0)
}
const provider = process.argv[process.argv.indexOf('--provider') + 1]
const folder = process.env.CLAUDE_CONFIG_DIR ?? process.env.CODEX_HOME ?? ''
if (folder && !process.argv.includes('models')) appendFileSync(join(folder, 'quota-reads'), process.argv.slice(2).join(' ') + '\\n')
if (existsSync(join(folder, 'unreadable'))) process.exit(1)
if (existsSync(join(folder, 'hold'))) {
  writeFileSync(join(folder, 'held'), '')
  const pause = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + ${WAIT_MS}
  while (existsSync(join(folder, 'hold'))) {
    if (Date.now() > deadline) {
      console.error('the held quota read was never released')
      process.exit(1)
    }
    Atomics.wait(pause, 0, 0, 50)
  }
}
if (existsSync(join(folder, 'signed-out'))) {
  console.log(JSON.stringify({ providers: [{ provider, state: { authStatus: 'unusable' } }] }))
  process.exit(1)
}
if (existsSync(join(folder, 'rate-limited'))) {
  const retryAfter = readFileSync(join(folder, 'rate-limited'), 'utf8').trim()
  console.log(JSON.stringify({ schemaVersion: 5, providers: [{ provider, plan: 'max', state: { status: 'rate_limited', stale: false, error: 'Claude quota endpoint rate limited retry after ' + retryAfter, retryAfter }, windows: [] }] }))
  process.exit(0)
}
if (existsSync(join(folder, 'answer.json')) && !process.argv.includes('models')) {
  console.log(readFileSync(join(folder, 'answer.json'), 'utf8'))
  process.exit(0)
}
const spent = existsSync(join(folder, 'exhausted'))
const percent = existsSync(join(folder, 'percent')) ? Number(readFileSync(join(folder, 'percent'), 'utf8')) : undefined
const remaining = spent ? 0 : percent
const windows = existsSync(join(folder, 'windows')) ? JSON.parse(readFileSync(join(folder, 'windows'), 'utf8')) : undefined
const reading = { scope: 'all_models', status: 'known', effectivePercentRemaining: remaining }
const effectiveAvailability = remaining === undefined ? [] : [reading]
if (existsSync(join(folder, 'unknown'))) effectiveAvailability.push({ scope: 'all_models', status: 'unknown' })
if (process.argv.includes('models')) console.log(existsSync(join(folder, 'models.json')) ? readFileSync(join(folder, 'models.json'), 'utf8') : '{}')
else console.log(JSON.stringify({ schemaVersion: 5, providers: [{ provider, state: { status: 'fresh', stale: existsSync(join(folder, 'stale')) }, quotaSemantics: { status: 'known', effectiveAvailability }, windows }] }))
`,
  )
  chmodSync(
    quota,
    0o755,
  )
  process.env.PATH = `${bin}:${process.env.PATH}`
  saveDispatch({
    meta: {
      actor: 'cli',
      at: new Date().toISOString(),
    },
    document: {
      rules: {},
      levels: Object.fromEntries([
        'simple',
        'medium',
        'hard',
        'premium',
      ].map(level => [
        level,
        {
          when: `${level} work`,
          effort: 'medium',
          models: [{ harness: 'claude' }],
        },
      ])),
      main: 'claude:test',
      default: [{ harness: 'claude' }],
      accounts: {
        'claude:test': {
          provider: 'claude',
          folder: claude,
        },
        'codex:test': {
          provider: 'codex',
          folder: codex,
        },
      },
    },
  })
}

export interface OthrysOptions {
  reminderScheduler?: ReminderScheduler
  compactionDelay?: number
  queueDelay?: number
  codexConfig?: Record<string, unknown>
  upgradeRoot?: string
  restart?(): void | Promise<void>
  stallCheckDelay?: number
  idleDelay?: number
  stallNow?({ titanId }: { titanId: string }): number
  upgradeCheckNow?(): number
  diskCleanupMs?: number
  backupRetentionNow?(): number
  stopGrace?: number
  probeTimeout?: number
  taskFilesRecheckMs?: number
  heatCheckMs?: number
  clockCheckMs?: number
  accountCheckMs?: number
  build?: string
  keepHelperOff?: boolean
  hypnosKeepAwake?: KeepAwakeHost
  runnerAgents?: boolean
}

export type Othrys = Awaited<ReturnType<typeof startOthrys>>

// Starts the server once for a test file; it stops when the file ends.
export async function startOthrys({
  reminderScheduler,
  compactionDelay,
  queueDelay,
  codexConfig,
  upgradeRoot,
  restart,
  stallCheckDelay,
  idleDelay,
  stallNow,
  upgradeCheckNow,
  diskCleanupMs,
  backupRetentionNow,
  stopGrace,
  probeTimeout,
  taskFilesRecheckMs,
  heatCheckMs,
  clockCheckMs,
  accountCheckMs,
  build,
  hypnosKeepAwake,
  keepHelperOff = true,
  runnerAgents = false,
}: OthrysOptions = {}) {
  const home = othrysHome()
  const root = join(
    process.env.TMPDIR!,
    'othrys-run',
  )
  mkdirSync(
    root,
    { recursive: true },
  )
  fakeLogins({ root })
  const claude = fakeClaude()
  const codex = fakeCodex({ config: codexConfig })
  const pi = fakePi()
  let server: RunningServer | undefined
  let titans = 0
  let homePage: Awaited<ReturnType<typeof openHomePage>> | undefined
  // Kept across stops, so an open page reconnects to the server that replaces this one.
  let port: number | undefined

  const start = async ({
    queueDelay: resumedQueueDelay = queueDelay,
    followDelay = 100,
    calmAfterStartMs = 0,
    runnerVersion,
  }: {
    queueDelay?: number
    followDelay?: number
    calmAfterStartMs?: number
    runnerVersion?: string
  } = {}) => {
    server = await startServer({
      runnerVersion,
      port,
      query: claude.query,
      spawnCodex: codex.spawnCodex,
      spawnPi: pi.spawnPi,
      wakeDelay: 50,
      reminderScheduler,
      // Retries wait longer than a test file, so only the owner's messages try a failed start again.
      retryDelays: [600_000],
      followDelay,
      spoolDelay: 50,
      cleanupDelay: 0,
      quietLogDelay: 500,
      mergeChecks: {
        delay: 50,
        limit: 500,
      },
      recoveryPause: 100,
      compactionDelay,
      queueDelay: resumedQueueDelay,
      upgradeRoot: upgradeRoot ?? join(
        root,
        'no-upgrade-folder',
      ),
      restart,
      stallCheckDelay,
      idleDelay,
      stallNow,
      upgradeCheckNow,
      diskCleanupMs,
      backupRetentionNow,
      stopGrace,
      probeTimeout,
      taskFilesRecheckMs,
      heatCheckMs,
      clockCheckMs,
      accountCheckMs,
      calmAfterStartMs,
      build,
      hypnosKeepAwake,
      keepHelperOff,
      agentsInRunner: runnerAgents ? undefined : false,
    })
    port = server.port
    homePage = await openHomePage({
      port,
      recordFrames: false,
    })

    return server
  }

  const close = async ({ restarting }: { restarting: boolean }) => {
    homePage?.close()
    homePage = undefined
    await server?.close({ restarting })
    server = undefined
  }

  const stop = () => close({ restarting: false })

  try {
    await start()
  } catch (error) {
    await stop()

    throw error
  }

  testServerStops.push(stop)

  const testOfTitan = new Map<string, ReturnType<typeof TestRunner.getCurrentTest>>()

  // KEEP: read from the test itself: its result is set before afterEach, while onTestFinished runs after it.
  const testPassed = ({ id }: { id: string }) => testOfTitan.get(id)?.result?.state === 'pass'

  const forgetFinishedTitans = () => {
    for (const id of [...testOfTitan.keys()].filter(id => testPassed({ id }))) {
      testOfTitan.delete(id)
      removeScratch({
        path: join(
          home,
          'titans',
          id,
        ),
      })
    }
  }

  const sessions = () => [
    ...claude.sessions,
    ...codex.sessions,
    ...pi.sessions,
  ]

  return {
    claude,
    codex,
    pi,
    port: () => server!.port,
    home: () => homePage!.read().home,
    cursor: () => homePage!.read().cursor,
    // Stops the server and starts it again on the same home and port, as a restart does.
    restart: async ({
      whileStopped,
      queueDelay,
      followDelay,
      calmAfterStartMs,
      runnerVersion,
      restored,
    }: {
      whileStopped?(): void | Promise<void>
      queueDelay?: number
      followDelay?: number
      calmAfterStartMs?: number
      runnerVersion?: string
      restored?: { id: string }
    } = {}) => {
      await close({ restarting: true })
      await codex.allEnded()
      await closeNativeHomes()
      forgetFinishedTitans()
      await whileStopped?.()
      // KEEP: The next server must read from disk, as after a real restart, what the test wrote.
      await closeNativeHomes()
      const restarted = await start({
        queueDelay,
        followDelay,
        calmAfterStartMs,
        runnerVersion,
      })

      if (restored) {
        await restarted.open({ id: restored.id })
      }
    },
    start,
    stop,
    // A Titan of its own, created through the CLI and served once the server mounts it.
    titan: async ({
      id = `h${++titans}`,
      create = true,
    }: {
      id?: string
      create?: boolean
    } = {}) => {
      const finished = testPassed({ id })
      const titan = titanClient({
        titanId: id,
        root,
        sessions,
        port: () => server!.port,
      })

      if (create) {
        await titan.owner({
          args: [
            'titan',
            'create',
            id,
            '--helper',
            'off',
          ],
        })
      }

      await server!.open({ id })
      await until({
        what: `Titan ${id} to reach the home socket`,
        check: async () => {
          const endedWithItsTitan = homePage!.closed()

          if (endedWithItsTitan) {
            homePage = await openHomePage({
              port: server!.port,
              titanId: id,
              recordFrames: false,
            })
          }

          return id in homePage!.read().home.scopes
        },
      })

      const test = TestRunner.getCurrentTest()

      if ((create || finished) && test) {
        testOfTitan.set(
          id,
          test,
        )
      }

      return titan
    },
  }
}

export type Titan = ReturnType<typeof titanClient>

function titanClient({
  titanId,
  root,
  sessions,
  port,
}: {
  titanId: string
  root: string
  sessions: () => AgentSession[]
  port: () => number
}) {
  const cli = ({
    args,
    env,
    input,
  }: {
    args: string[]
    env: NodeJS.ProcessEnv
    input?: string
  }) => operation({
    args: [
      ...withTestLevel({ args }),
      '--titan',
      titanId,
    ],
    env,
    input,
  })

  const succeeds = async ({
    args,
    env,
    input,
  }: {
    args: string[]
    env: NodeJS.ProcessEnv
    input?: string
  }) => {
    const run = await cli({
      args,
      env,
      input,
    })

    if (run.status !== 0) {
      const outcome = run.status === null ? `signal ${run.signal}` : `status ${run.status}`

      throw new Error(`othrys ${args.join(' ')} exited with ${outcome}:\n${run.stdout}${run.stderr}`)
    }

    return parsed(run)
  }

  const refused = async ({
    args,
    env,
    input,
  }: {
    args: string[]
    env: NodeJS.ProcessEnv
    input?: string
  }) => {
    const run = await cli({
      args,
      env,
      input,
    })

    if (run.status === 0) {
      throw new Error(`othrys ${args.join(' ')} succeeded:\n${run.stdout}`)
    }

    const output = parsed(run)

    return {
      status: run.status,
      code: output.code as string | undefined,
      error: output.error as string | undefined,
      help: output.help as string[] | undefined,
    }
  }

  const agent = async ({
    cwd,
    titan,
    received = false,
  }: {
    cwd?: string
    titan?: boolean
    received?: boolean
  }) => {
    const session = await until({
      what: cwd ? `an agent in ${cwd}` : `Titan ${titanId}'s agent`,
      check: () => sessions().findLast(s => s.env.OTHRYS_TITAN === titanId
        && (titan ? s.env.OTHRYS_ACTOR === 'titan' : s.cwd === cwd)),
    })

    if (received) {
      await until({
        what: 'the selected agent to receive its first input',
        check: () => session.received.length > 0,
      })
    }

    return session
  }

  const folder = ({ name }: { name: string }) => {
    const path = join(
      root,
      titanId,
      name,
    )
    mkdirSync(
      path,
      { recursive: true },
    )

    return path
  }

  const owner = ({
    args,
    input,
  }: {
    args: string[]
    input?: string
  }) => succeeds({
    args,
    input,
    env: ownerEnv(),
  })

  // The task as `task show` prints it.
  const task = async ({ key }: { key: string }) => (await owner({
    args: [
      'task',
      'show',
      key,
    ],
  })).task

  const startTask = async ({
    key,
    harness = 'claude',
  }: {
    key: string
    harness?: 'claude' | 'codex' | 'pi'
  }) => {
    const path = folder({ name: key })
    await owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        `Task ${key}`,
        '--key',
        key,
        '--folder',
        path,
        '--brief',
        `Brief for ${key}`,
      ],
    })
    await owner({
      args: [
        'task',
        'start',
        key,
        '--harness',
        harness,
      ],
    })
    const worker = await agent({ cwd: path })
    const launchTurns = harness === 'codex' ? 2 : 1
    await until({
      what: `${key}'s launch turns to finish`,
      check: () => worker.answered === launchTurns,
    })

    return {
      folder: path,
      worker,
    }
  }

  return {
    id: titanId,
    folder,
    task,
    startTask,
    owner,
    ownerRefused: ({
      args,
      input,
    }: {
      args: string[]
      input?: string
    }) => refused({
      args,
      input,
      env: ownerEnv(),
    }),
    as: ({
      session,
      env = session.env,
    }: {
      session: AgentSession
      env?: NodeJS.ProcessEnv
    }) => ({
      run: ({
        args,
        input,
      }: {
        args: string[]
        input?: string
      }) => succeeds({
        args,
        env,
        input,
      }),
      refused: ({
        args,
        input,
      }: {
        args: string[]
        input?: string
      }) => refused({
        args,
        env,
        input,
      }),
    }),
    agent,
    // The owner writes in Titan's chat; resolves with Titan's session once it heard the text.
    chat: async ({ text }: { text: string }) => {
      const before = new Map(sessions().map(session => [
        session,
        session.received.length,
      ]))
      const sent = await othrys({
        args: [
          'send',
          '--text',
          text,
          '--titan',
          titanId,
          '--json',
        ],
        env: ownerEnv(),
      })

      if (sent.status !== 0) {
        throw new Error(`Titan send failed: ${sent.stderr}`)
      }

      return until({
        what: `Titan to hear "${text}"`,
        check: () => sessions().findLast(session => session.env.OTHRYS_TITAN === titanId
          && session.env.OTHRYS_ACTOR === 'titan'
          && session.received.slice(before.get(session) ?? 0).some(heard => heard.endsWith(text) || heard.includes(`${text}\n<othrys-wake>`))),
      })
    },
    page: ({ cards }: { cards?: string[] } = {}) => openPage({
      port: port(),
      titanId,
      cards,
    }),
  }
}

export async function agentCli({
  session,
  titan,
  args,
}: {
  session: AgentSession
  titan: Titan
  args: string[]
}) {
  const run = await othrys({
    args: [
      ...args,
      '--titan',
      titan.id,
      '--json',
    ],
    env: session.env,
  })

  return {
    status: run.status,
    output: parsed({ stdout: run.stdout || run.stderr }),
  }
}
