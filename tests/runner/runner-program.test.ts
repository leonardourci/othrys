// Runs for: apps/server/runner, apps/server/programs, apps/server/agents
// Holds: Titan's agent in the runner, a real process that starts real agents, from its first message to the end of both.
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { commandSessions } from '#agents/agent-command.ts'
import { claudeProvider } from '#agents/claude.ts'
import { codexProvider } from '#agents/codex.ts'
import { piProvider } from '#agents/pi.ts'
import type { RunnerStatus } from '#runner/connection.ts'
import { PROTOCOL } from '#runner/frames.ts'
import { openLink } from '#runner/link.ts'
import { serveRunner } from '#runner/server.ts'
import { othrysHome } from '#store/paths.ts'
import { processStart } from '#store/process-identity.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

let othrys: Othrys

const heardPath = () => join(
  othrysHome(),
  'heard.jsonl',
)

const NOTE_AND_WAIT_AGENT = `let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => input += chunk)
process.stdin.on('end', () => {
  const line = JSON.stringify({ input, pid: process.pid, parent: process.ppid })
  require('node:fs').appendFileSync(${JSON.stringify(heardPath())}, line + '\\n')
  setInterval(() => {}, 1000)
})`

beforeAll(async () => {
  othrys = await startOthrys()
  editSettings({
    change: ({ document }) => {
      document.accounts = {}
      delete document.dispatch.main
      document.dispatch.rules = {}
      document.dispatch.default = [
        {
          harness: 'agent',
          account: 'agent:busy',
          model: 'tiny',
        },
      ]
      document.global.agentsInRunner = true
      document.global.agents = {
        busy: {
          label: 'Busy',
          command: [
            process.execPath,
            '-e',
            NOTE_AND_WAIT_AGENT,
          ],
          models: ['tiny'],
        },
      }
    },
  })
})

const runnerPid = async () => {
  const health = await fetch(`http://127.0.0.1:${othrys.port()}/health`)
  const { runners } = await health.json() as { runners: RunnerStatus[] }

  return runners[0]!.pid
}

const heard = () => existsSync(heardPath()) ? readFileSync(
  heardPath(),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line) as {
    input: string
    pid: number
    parent: number
  }) : []

async function tell({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) {
  await titan.owner({
    args: [
      'send',
      '--text',
      text,
    ],
  })

  return await until({
    what: `an agent to hear "${text}"`,
    check: () => heard().find(agent => agent.input.includes(text)),
  })
}

const gone = ({ pid }: { pid: number }) => until({
  what: `process ${pid} to end`,
  check: async () => await processStart({ pid }) === null,
})

test(
  'Titan\'s agent runs in the runner, and both end when Othrys stops',
  async () => {
    await othrys.restart()
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work until Othrys stops',
    })
    const runner = await runnerPid()
    expect(agent.parent).toBe(runner)
    expect(runner).not.toBe(process.pid)

    await othrys.stop()
    await gone({ pid: agent.pid })
    await gone({ pid: runner })
  },
)

test(
  'when the runner is killed its agent stops too, and the turn goes on in a new runner',
  async () => {
    await othrys.restart()
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work until the runner dies',
    })
    const runner = await runnerPid()
    process.kill(
      runner,
      'SIGKILL',
    )
    await gone({ pid: agent.pid })

    const next = await until({
      what: 'a new agent to go on with the turn',
      check: () => heard().find(({ input }) => input.includes('cut your last turn')),
    })
    expect(next.parent).toBe(await runnerPid())
    expect(next.parent).not.toBe(runner)
  },
)

test(
  'only the home\'s token opens the runner, and a newer Othrys replaces the one before',
  async () => {
    const runner = await serveRunner({
      providers: {
        agent: commandSessions(),
        'claude-code': claudeProvider({}),
        codex: codexProvider({}),
        pi: piProvider(),
      },
      port: 0,
      token: 'the-home-token',
      version: '1.0.0',
      aloneMs: 60_000,
      withoutOthrys: () => {},
    })

    const connectWith = ({ token }: { token: string }) => {
      const answer = Promise.withResolvers<unknown>()
      const closed = Promise.withResolvers<void>()
      const link = openLink({
        socket: connect({
          host: '127.0.0.1',
          port: runner.port,
        }),
        onFrame: ({ frame }) => answer.resolve(frame.type),
        onClose: () => {
          answer.resolve('closed')
          closed.resolve()
        },
      })
      onTestFinished(() => link.close())
      link.send({
        frame: {
          type: 'hello',
          protocol: PROTOCOL,
          token,
        },
      })

      return {
        answer: answer.promise,
        closed: closed.promise,
      }
    }

    expect(await connectWith({ token: 'another-token1' }).answer).toBe('closed')
    const first = connectWith({ token: 'the-home-token' })
    expect(await first.answer).toBe('welcome')
    expect(await connectWith({ token: 'another-token1' }).answer).toBe('closed')
    expect(await connectWith({ token: 'the-home-token' }).answer).toBe('welcome')
    await first.closed
  },
)
