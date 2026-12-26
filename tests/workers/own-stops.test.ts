// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
// Holds: an agent's `pkill`, `killall` and `tmux kill-server` reach what that agent started, also from inside a pane of a tmux server another agent started, and leave everything else running; a job in that shared server reports to the worker that started it. It starts real processes, and a fake `tmux` answers from files the test writes.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrys as command, startOthrys, until, type Othrys } from '../setup/othrys.ts'

const IDLE = 'setInterval(() => {}, 1000)'
const scratch = mkdtempSync(join(
  tmpdir(),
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
  new-session) for mark; do :; done; printf %s "$mark" > ${scratch}/mark
    shift; while [ "$1" = -e ]; do echo "$2"; shift 2; done > ${scratch}/session-variables ;;
  list-panes) cat ${scratch}/panes ;;
  list-sessions) cat ${scratch}/sessions ;;
  kill-session) [ "$3" != '$9' ] ;;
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

    const serverRunningOther = await start({
      env: agent.env,
      args: [
        '-e',
        `const env = { ...process.env, OTHRYS_AGENT: process.argv[1] }
const { pid } = require('node:child_process').spawn(process.execPath, process.argv.slice(2), { env, stdio: 'ignore' })
console.log(pid)
${IDLE}`,
        other.env.OTHRYS_AGENT!,
        ...args,
      ],
    })
    const [listed] = await once(
      serverRunningOther.stdout!,
      'data',
    )
    const nested = Number(listed)
    onTestFinished(() => {
      process.kill(
        nested,
        'SIGKILL',
      )
    })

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

    expect(await endedBy({ job: serverRunningOther })).toBe('SIGTERM')
    expect(left).toContain(`(${nested})`)
    expect(running({ pid: nested })).toBe(true)

    for (const job of others) {
      expect(left).toContain(`(${job.pid})`)
      expect(await stillRan({ job })).toBe(true)
    }

    expect(run({
      env: agent.env,
      command: `pkill -f ${marker}; echo "exit $?"`,
    }).stdout).toBe('exit 1\n')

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
    const longName = `long-${randomUUID()}`

    const link = ({ name }: { name: string }) => {
      const path = join(
        scratch,
        name,
      )
      symlinkSync(
        program,
        path,
      )

      return path
    }

    const target = link({ name: longName })
    const ownNamed = await start({
      env: agent.env,
      program: target,
      args: input,
    })
    const alike = await start({
      env: agent.env,
      program: link({ name: `${longName}-other` }),
      args: input,
    })
    const otherNamed = await start({
      env: other.env,
      program: target,
      args: input,
    })
    expect(run({
      env: agent.env,
      command: `killall -INT ${longName}`,
    }).status).toBe(0)
    expect(await endedBy({ job: ownNamed })).toBe('SIGINT')
    expect(await stillRan({ job: alike })).toBe(true)
    expect(await stillRan({ job: otherNamed })).toBe(true)

    const short = `job-${randomUUID().slice(
      0,
      8,
    )}`
    const ownShort = await start({
      env: agent.env,
      program: link({ name: short }),
      args: input,
    })
    run({
      env: agent.env,
      command: `killall ${short}`,
    })
    expect(await endedBy({ job: ownShort })).toBe('SIGTERM')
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

    const script = ({ name }: { name: string }) => {
      const command = `while [ ! -e ${scratch}/go-${name} ]; do sleep 0.05; done; pkill -f ${marker}; echo $? > ${scratch}/went-${name}; sleep 60`

      return `spawn('sh', ['-c', ${JSON.stringify(command)}], { stdio: 'ignore', env: { ...process.env, TMUX: 'shared' } })`
    }

    const server = await start({
      env: agent.env,
      program,
      args: [
        '-e',
        `const { spawn } = require('node:child_process')
const panes = [${pane}, ${pane}, ${script({ name: 'neighbor' })}, ${script({ name: 'nobody' })}]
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
      neighborScript,
      nobodyScript,
    ] = JSON.parse(String(listed)) as [number, number, number, number]
    writeFileSync(
      file({ name: 'panes' }),
      `${own} ${marks.agent}\n${theirs} ${marks.other}\n${neighborScript} ${marks.other}\n${nobodyScript} \n`,
    )

    const letGo = async ({ name }: { name: string }) => {
      writeFileSync(
        file({ name: `go-${name}` }),
        '',
      )
      const went = file({ name: `went-${name}` })

      return until({
        what: `the ${name} script to finish its pkill`,
        check: () => existsSync(went) && readFileSync(
          went,
          'utf8',
        ).trim(),
      })
    }

    expect(await letGo({ name: 'nobody' })).toBe('1')
    expect(running({ pid: own })).toBe(true)
    expect(running({ pid: theirs })).toBe(true)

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
    expect(await letGo({ name: 'neighbor' })).toBe('0')
    await until({
      what: 'the neighbor’s own pane to end',
      check: () => !running({ pid: theirs }),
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

    writeFileSync(
      file({ name: 'sessions' }),
      `$1 ${marks.agent} builds\n$9 ${marks.agent} stuck\n`,
    )
    const stuck = run({
      env: agent.env,
      command: 'tmux kill-server',
    })
    expect(stuck.stderr).toBe('tmux: ended builds\ntmux: could not end stuck\n')
    expect(stuck.status).toBe(3)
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

test(
  'a job in the tmux server another worker started reports its end to the worker that started the job',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'starts-job' })
    const { worker: startedServer } = await titan.startTask({ key: 'started-server' })
    run({
      env: worker.env,
      command: 'tmux new-session -d -s build "make"',
    })
    const sessionVariables = readFileSync(
      join(
        scratch,
        'session-variables',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => {
        const equals = line.indexOf('=')

        return [
          line.slice(
            0,
            equals,
          ),
          line.slice(equals + 1),
        ]
      })
    const job: NodeJS.ProcessEnv = {
      ...startedServer.env,
      ...Object.fromEntries(sessionVariables),
    }

    const text = 'Background job finished: make; exit code 0'
    const sent = await command({
      args: [
        'send',
        '--task',
        job.OTHRYS_TASK ?? '',
        '--titan',
        job.OTHRYS_TITAN ?? '',
        '--text',
        text,
      ],
      env: job,
    })
    expect(
      sent.status,
      sent.stderr,
    ).toBe(0)
    await until({
      what: 'the worker to hear that its job ended',
      check: () => worker.received.some(message => message.includes(text)),
    })
    expect(startedServer.received.some(message => message.includes(text))).toBe(false)
  },
)
