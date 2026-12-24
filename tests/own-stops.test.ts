import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

const IDLE = 'setInterval(() => {}, 1000)'
const scratch = mkdtempSync(join(
  process.env.TMPDIR!,
  'own-stops-',
))
const jobs: ChildProcess[] = []
let othrys: Othrys

beforeAll(async () => {
  writeFileSync(
    join(
      scratch,
      'tmux',
    ),
    `#!/bin/sh
echo "$@" >> ${scratch}/calls
case "$1" in
  new-session) for mark; do :; done; printf %s "$mark" > ${scratch}/mark ;;
  list-panes) cat ${scratch}/panes ;;
  list-sessions) cat ${scratch}/sessions ;;
esac
`,
    { mode: 0o755 },
  )
  process.env.PATH = `${scratch}:${process.env.PATH}`
  othrys = await startOthrys()
})

afterEach(() => {
  for (const job of jobs.splice(0)) {
    job.kill('SIGKILL')
  }
})

const start = async ({
  env,
  program = process.execPath,
  args,
}: {
  env: NodeJS.ProcessEnv
  program?: string
  args: string[]
}) => {
  const job = spawn(
    program,
    args,
    {
      env,
      stdio: [
        'ignore',
        'pipe',
        'inherit',
      ],
    },
  )
  jobs.push(job)
  await once(
    job,
    'spawn',
  )

  return job
}

const run = ({
  env,
  command,
}: {
  env: NodeJS.ProcessEnv
  command: string
}) => spawnSync(
  'sh',
  [
    '-c',
    command,
  ],
  {
    env,
    encoding: 'utf8',
  },
)

const endedBy = async ({ job }: { job: ChildProcess }) => {
  if (job.signalCode === null) {
    await once(
      job,
      'exit',
    )
  }

  return job.signalCode
}

const stillRan = async ({ job }: { job: ChildProcess }) => {
  job.kill('SIGKILL')

  return await endedBy({ job }) === 'SIGKILL'
}

const running = ({ pid }: { pid: number }) => {
  try {
    process.kill(
      pid,
      0,
    )

    return true
  } catch {
    return false
  }
}

test(
  'an agent’s pkill and killall stop what it started, name what they leave alone and spare the shell that calls them',
  async () => {
    const titan = await othrys.titan()
    const { worker: agent } = await titan.startTask({ key: 'stops' })
    const { worker: other } = await titan.startTask({ key: 'keeps' })
    const marker = `job-${randomUUID()}`
    const args = [
      '-e',
      IDLE,
      marker,
    ]
    const own = await start({
      env: agent.env,
      args,
    })
    const others = [
      await start({
        env: other.env,
        args,
      }),
      await start({
        env: process.env,
        args: [
          ...args,
          `OTHRYS_AGENT=${agent.env.OTHRYS_AGENT}`,
        ],
      }),
    ]

    const stopped = run({
      env: agent.env,
      command: `pkill -f ${marker}; echo "exit $?"`,
    })
    expect(stopped.stdout).toBe('exit 0\n')
    const [
      reached,
      left,
    ] = stopped.stderr.split('left alone')
    expect(reached).toContain(`(${own.pid})`)
    expect(await endedBy({ job: own })).toBe('SIGTERM')

    for (const job of others) {
      expect(left).toContain(`(${job.pid})`)
      expect(await stillRan({ job })).toBe(true)
    }

    expect(run({
      env: agent.env,
      command: `pkill -f ${marker}; echo "exit $?"`,
    })).toMatchObject({
      stdout: 'exit 1\n',
      stderr: '',
    })

    const [
      program,
      input,
    ] = process.platform === 'linux' ? [
      '/bin/sleep',
      ['60'],
    ] : [
      process.execPath,
      [
        '-e',
        IDLE,
      ],
    ]
    const name = `job-${randomUUID().slice(
      0,
      8,
    )}`
    const link = join(
      scratch,
      name,
    )
    symlinkSync(
      program,
      link,
    )
    const ownNamed = await start({
      env: agent.env,
      program: link,
      args: input,
    })
    const otherNamed = await start({
      env: other.env,
      program: link,
      args: input,
    })
    expect(run({
      env: agent.env,
      command: `killall -INT ${name}`,
    }).status).toBe(0)
    expect(await endedBy({ job: ownNamed })).toBe('SIGINT')
    expect(await stillRan({ job: otherNamed })).toBe(true)
  },
)

test(
  'in the tmux server everybody shares, an agent stops only its own sessions, also from inside a pane',
  async () => {
    const titan = await othrys.titan()
    const { worker: agent } = await titan.startTask({ key: 'panes' })
    const { worker: other } = await titan.startTask({ key: 'neighbor' })
    const marker = `job-${randomUUID()}`
    const file = ({ name }: { name: string }) => join(
      scratch,
      name,
    )

    const markOf = ({ env }: { env: NodeJS.ProcessEnv }) => {
      run({
        env,
        command: 'tmux new-session -d -s jobs "sleep 1"',
      })

      return readFileSync(
        file({ name: 'mark' }),
        'utf8',
      )
    }

    const marks = {
      agent: markOf({ env: agent.env }),
      other: markOf({ env: other.env }),
    }

    mkdirSync(file({ name: 'server' }))
    const program = file({ name: 'server/tmux' })
    symlinkSync(
      process.execPath,
      program,
    )
    const pane = `spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}, '${marker}'], { stdio: 'ignore' })`
    const script = `while [ ! -e ${scratch}/go ]; do sleep 0.05; done; pkill -f ${marker}; echo $? > ${scratch}/went; sleep 60`
    const server = await start({
      env: agent.env,
      program,
      args: [
        '-e',
        `const { spawn } = require('node:child_process')
const panes = [${pane}, ${pane}, spawn('sh', ['-c', ${JSON.stringify(script)}], { stdio: 'ignore', env: { ...process.env, TMUX: 'shared' } })]
console.log(JSON.stringify(panes.map(pane => pane.pid)))
${IDLE}`,
        marker,
      ],
    })
    const [listed] = await once(
      server.stdout!,
      'data',
    )
    const [
      own,
      theirs,
      scripted,
    ] = JSON.parse(String(listed)) as [number, number, number]
    writeFileSync(
      file({ name: 'panes' }),
      `${own} ${marks.agent}\n${theirs} ${marks.other}\n${scripted} ${marks.other}\n`,
    )

    run({
      env: agent.env,
      command: `pkill -f ${marker}`,
    })
    await until({
      what: 'the agent’s own pane to end',
      check: () => !running({ pid: own }),
    })
    expect(running({ pid: theirs })).toBe(true)

    const outside = await start({
      env: agent.env,
      args: [
        '-e',
        IDLE,
        marker,
      ],
    })
    writeFileSync(
      file({ name: 'go' }),
      '',
    )
    await until({
      what: 'the neighbor’s pane script to stop its own job',
      check: () => existsSync(file({ name: 'went' })) && !running({ pid: theirs }),
    })
    expect(await stillRan({ job: outside })).toBe(true)
    expect(await stillRan({ job: server })).toBe(true)

    writeFileSync(
      file({ name: 'sessions' }),
      `$1 ${marks.agent} builds\n$2 ${marks.other} their builds\n$3  owner\n`,
    )
    writeFileSync(
      file({ name: 'calls' }),
      '',
    )
    const ended = run({
      env: agent.env,
      command: 'tmux kill-server',
    })
    expect(ended.stderr).toContain('their builds, owner')
    expect(readFileSync(
      file({ name: 'calls' }),
      'utf8',
    ).split('\n')
      .filter(call => call.startsWith('kill-'))).toEqual(['kill-session -t $1'])
  },
)

test(
  'an unidentifiable tmux pane cannot fall back to the system pkill',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'unknown-pane' })
    const marker = `job-${randomUUID()}`
    const job = await start({
      env: process.env,
      args: [
        '-e',
        IDLE,
        marker,
      ],
    })
    const stopped = run({
      env: {
        ...worker.env,
        TMUX: 'unknown',
      },
      command: `pkill -f ${marker}`,
    })

    expect(stopped.status).toBe(3)
    expect(await stillRan({ job })).toBe(true)
  },
)

test(
  'a Codex agent’s shells get the same commands, since a login shell would put the system’s first',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'codex-stops',
      harness: 'codex',
    })
    const path = worker.config?.['shell_environment_policy.set.PATH']
    const [folder] = String(path).split(':')
    expect(path).toBe(worker.env.PATH)
    expect(existsSync(join(
      folder!,
      'pkill',
    ))).toBe(true)
  },
)
