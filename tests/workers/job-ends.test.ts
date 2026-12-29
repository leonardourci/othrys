// Runs for: apps/server/agents, apps/server/messages, apps/server/workers
// Holds: a worker that waits hears once when a tmux session it started ends, and hears nothing more when the job’s own message woke it, when it is done, when the job is another worker’s, or when tmux did not answer in time. A fake `tmux` keeps the sessions in a file.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, test } from 'vitest'
import type { AgentSession } from '../setup/agents.ts'
import { agentCli, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

const scratch = mkdtempSync(join(
  tmpdir(),
  'job-ends-',
))
const sessionsFile = join(
  scratch,
  'sessions',
)
const checksFile = join(
  scratch,
  'checks',
)
const stuckFile = join(
  scratch,
  'stuck',
)
const stoppedFile = join(
  scratch,
  'stopped',
)
let othrys: Othrys

beforeAll(async () => {
  writeFileSync(
    join(
      scratch,
      'tmux',
    ),
    `#!/bin/sh
case "$1" in
  new-session)
    for mark; do :; done
    while [ "$1" != -s ]; do shift; done
    echo "1-\\$$$ $mark $2" >> ${sessionsFile} ;;
  list-sessions)
    echo check >> ${checksFile}
    if [ -e ${stuckFile} ]; then
      sleep 30 >/dev/null 2>&1 &
      sleeper=$!
      trap 'kill $sleeper; echo stopped >> ${stoppedFile}; exit 0' TERM
      wait
    fi
    [ -s ${sessionsFile} ] || { echo 'no server running on /tmp/tmux-1/default' >&2; exit 1; }
    cat ${sessionsFile} ;;
esac
`,
    { mode: 0o755 },
  )
  process.env.PATH = `${scratch}:${process.env.PATH}`
  othrys = await startOthrys({ stallCheckDelay: 250 })
})

beforeEach(() => writeFileSync(
  sessionsFile,
  '',
))

const startJob = ({
  worker,
  name,
}: {
  worker: AgentSession
  name: string
}) => {
  const started = spawnSync(
    'tmux',
    [
      'new-session',
      '-d',
      '-s',
      name,
      'make',
    ],
    {
      env: worker.env,
      encoding: 'utf8',
    },
  )
  expect(
    started.status,
    started.stderr,
  ).toBe(0)
}

const endJob = ({ name }: { name: string }) => {
  const left = readFileSync(
    sessionsFile,
    'utf8',
  ).split('\n')
    .filter(line => line && !line.endsWith(` ${name}`))
  writeFileSync(
    `${sessionsFile}.next`,
    left.map(line => `${line}\n`).join(''),
  )
  renameSync(
    `${sessionsFile}.next`,
    sessionsFile,
  )
}

const checks = () => existsSync(checksFile) ? readFileSync(
  checksFile,
  'utf8',
).split('\n').length : 0

const twoChecks = async () => {
  const before = checks()
  await until({
    what: 'two more looks at the tmux sessions',
    check: () => checks() >= before + 2,
  })
}

const workerWithJob = async ({
  titan,
  key,
  line,
}: {
  titan: Titan
  key: string
  line: string
}) => {
  const { worker } = await titan.startTask({ key })
  await until({
    what: `${key} to end its first turn`,
    check: () => worker.answered === 1,
  })
  startJob({
    worker,
    name: key,
  })
  await workerLine({
    titan,
    key,
    line,
  })

  return worker
}

const endings = ({ worker }: { worker: AgentSession }) =>
  worker.received.filter(message => message.includes('Your tmux session'))

test(
  'a waiting worker whose job ends without a message hears it once, also when it was the last session of tmux',
  async () => {
    const titan = await othrys.titan()
    const waiting = await workerWithJob({
      titan,
      key: 'build',
      line: 'waiting: the build, it wakes me',
    })
    const done = await workerWithJob({
      titan,
      key: 'finished',
      line: 'done: the page is ready',
    })
    const neighbor = await workerWithJob({
      titan,
      key: 'neighbor',
      line: 'waiting: the tests',
    })
    await twoChecks()

    endJob({ name: 'build' })
    endJob({ name: 'finished' })
    await until({
      what: 'the waiting worker to hear that its job ended',
      check: () => endings({ worker: waiting }).length > 0,
    })
    await twoChecks()
    expect(endings({ worker: waiting })).toEqual([expect.stringContaining('Your tmux session build has ended.')])
    expect(endings({ worker: done })).toEqual([])
    expect(endings({ worker: neighbor })).toEqual([])

    endJob({ name: 'neighbor' })
    await until({
      what: 'the neighbor to hear that the last session ended',
      check: () => endings({ worker: neighbor }).length > 0,
    })
    expect(endings({ worker: neighbor })).toEqual([expect.stringContaining('Your tmux session neighbor has ended.')])
  },
)

test(
  'a worker that its job already woke hears nothing more when the session ends',
  async () => {
    const titan = await othrys.titan()
    const text = 'Background job finished: make'
    const worker = await workerWithJob({
      titan,
      key: 'reports-itself',
      line: 'waiting: the build, it wakes me',
    })
    await workerWithJob({
      titan,
      key: 'keeps-waiting',
      line: 'waiting: the tests',
    })
    await twoChecks()

    const turn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text: input }) => input.includes(text),
      hold: true,
    })
    const task = await titan.task({ key: 'reports-itself' })
    const sent = await agentCli({
      session: worker,
      titan,
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        text,
      ],
    })
    expect(sent.status).toBe(0)
    await until({
      what: 'the job’s own message to reach its worker',
      check: () => worker.received.some(message => message.includes(text)),
    })
    endJob({ name: 'reports-itself' })
    await twoChecks()
    turn.release()
    await until({
      what: 'the worker to end the turn its job started',
      check: () => worker.answered >= 2,
    })
    await twoChecks()
    expect(endings({ worker })).toEqual([])
  },
)

test(
  'a waiting worker hears nothing when tmux did not answer in time',
  async () => {
    const titan = await othrys.titan()
    const worker = await workerWithJob({
      titan,
      key: 'runs-on',
      line: 'waiting: the build',
    })
    await twoChecks()

    writeFileSync(
      stuckFile,
      '',
    )
    await until({
      what: 'a look at tmux to be stopped by its time limit',
      check: () => existsSync(stoppedFile),
    })
    rmSync(stuckFile)
    await twoChecks()
    expect(endings({ worker })).toEqual([])
  },
)
