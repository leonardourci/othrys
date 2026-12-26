// Runs for: apps/server/runner, apps/server/workers, apps/server/titan, apps/server/messages, apps/server/app
// Holds: agents in the runner through a restart, a crash and a stop of Othrys, with real processes on both sides.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { RunnerStatus } from '#runner/connection.ts'
import { enqueueSteering } from '#messages/inbox.ts'
import { startProcess } from '#programs/process.ts'
import { applyDecision } from '#store/decision.ts'
import { othrysHome } from '#store/paths.ts'
import { processStart } from '#store/process-identity.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { CLI, othrys as sendCommand, startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

let othrys: Othrys

const inHome = ({ name }: { name: string }) => join(
  othrysHome(),
  name,
)

beforeAll(async () => {
  const bin = join(
    process.env.TMPDIR!,
    'codex-agent',
  )
  mkdirSync(bin)
  symlinkSync(
    join(
      import.meta.dirname,
      '..',
      'setup',
      'fixtures',
      'codex-agent.mjs',
    ),
    join(
      bin,
      'codex',
    ),
  )
  othrys = await startOthrys({ realAgents: true })
  process.env.PATH = `${bin}:${process.env.PATH}`
  editSettings({
    change: ({ document }) => {
      document.dispatch.main = 'codex:test'
      document.dispatch.default = [{ harness: 'codex' }]
    },
  })
  await othrys.restart()
})

const heard = () => existsSync(inHome({ name: 'heard.jsonl' })) ? readFileSync(
  inHome({ name: 'heard.jsonl' }),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line) as {
    input: string
    thread: string
    transcript: string
    pid: number
  }) : []

const heardWith = ({ text }: { text: string }) => heard().filter(({ input }) => input.includes(text))

const letGo = ({ hold }: { hold: string }) => writeFileSync(
  inHome({ name: hold }),
  '',
)

async function tell({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) {
  const sent = await sendCommand({
    args: [
      'send',
      '--text',
      text,
      '--titan',
      titan.id,
      '--json',
    ],
    env: process.env,
  })
  expect(sent.stderr).toBe('')

  return await until({
    what: `Titan's agent to hear "${text}"`,
    check: () => heardWith({ text })[0],
  })
}

const activity = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.sessionActivity

const finished = ({ titan }: { titan: Titan }) => until({
  what: 'Titan\'s turn to be recorded as finished',
  check: () => activity({ titan }) === 'finished',
})

// How often a turn of this Titan was saved as ended, by its records on disk.
const endsSaved = ({ titan }: { titan: Titan }) => {
  const path = inHome({
    name: join(
      'titans',
      titan.id,
      'activity.log',
    ),
  })

  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ).trim()
    .split('\n')
    .map(line => (JSON.parse(line) as { id: string }).id)
    .filter(id => /^native:.+:(?:completed|interrupted|failed)$/.test(id)) : []
}

const runners = async () => (await (await fetch(`http://127.0.0.1:${othrys.port()}/health`)).json() as {
  runners: RunnerStatus[]
}).runners

const alive = async ({ pid }: { pid: number }) => await processStart({ pid }) !== null

const gone = ({ pid }: { pid: number }) => until({
  what: `process ${pid} to end`,
  check: async () => !await alive({ pid }),
})

const received = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => loadTitan({ titanId: titan.id }).state.titanMessages?.find(message => message.text === text)?.received

test(
  'a turn goes on while Othrys restarts, ends once in the records, and the same agent hears the next message',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work through a restart [hold:through-restart]',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(activity({ titan })).toBe('working')
    letGo({ hold: 'through-restart' })
    await finished({ titan })
    expect(endsSaved({ titan })).toHaveLength(1)
    expect(received({
      titan,
      text: 'Work through a restart [hold:through-restart]',
    })).toBeDefined()

    const next = await tell({
      titan,
      text: 'And one more thing',
    })
    expect(next.pid).toBe(agent.pid)
    await finished({ titan })
    // Nobody told the agent of a restart, and it heard each message once.
    expect(heard().filter(({ thread }) => thread === agent.thread)).toHaveLength(2)
    expect(endsSaved({ titan })).toHaveLength(2)
  },
)

test(
  'a turn that ends while Othrys is away is recorded once when it is back',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Finish while nobody listens [hold:while-away]',
    })
    await othrys.restart({
      whileStopped: async () => {
        letGo({ hold: 'while-away' })
        await until({
          what: 'the turn to end without Othrys',
          check: () => readFileSync(
            agent.transcript,
            'utf8',
          ).includes('task_complete'),
        })
      },
      restored: { id: titan.id },
    })
    await finished({ titan })
    await othrys.restart({ restored: { id: titan.id } })
    expect(activity({ titan })).toBe('finished')
    expect(endsSaved({ titan })).toHaveLength(1)
    expect(heard().filter(({ thread }) => thread === agent.thread)).toHaveLength(1)
    expect(await alive({ pid: agent.pid })).toBe(true)
  },
)

test(
  'a message Othrys saved as sent but never handed over reaches the running agent once',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Stay busy [hold:busy]',
    })
    const lost = {
      id: `${titan.id}-lost`,
      text: 'This one was only saved',
    }
    await othrys.restart({
      // What a crash between the save and the hand-over leaves.
      whileStopped: async () => {
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => {
            const meta = {
              actor: 'cli',
              at: '2026-01-01T00:00:00.000Z',
            }
            const { config } = writer.state
            applyDecision({
              writer,
              decision: titanEvent({
                state: writer.state,
                cardId: TITAN_CARD,
                meta: {
                  ...meta,
                  id: lost.id,
                },
                change: {
                  type: 'titan.message',
                  data: {
                    text: lost.text,
                    titan: config!.titan.id,
                    action: 'send',
                  },
                },
              }),
            })
            applyDecision({
              writer,
              decision: titanEvent({
                state: writer.state,
                cardId: TITAN_CARD,
                meta: {
                  ...meta,
                  id: `${lost.id}:hosted`,
                },
                change: {
                  type: 'titan.delivered',
                  data: { session: config!.titan.session! },
                },
              }),
            })
          },
        })
      },
      restored: { id: titan.id },
    })
    await until({
      what: 'the message to reach the agent',
      check: () => heardWith({ text: lost.text })[0],
    })
    letGo({ hold: 'busy' })
    await finished({ titan })
    await othrys.restart({ restored: { id: titan.id } })
    expect(heardWith({ text: lost.text })).toHaveLength(1)
    expect(heardWith({ text: lost.text })[0]!.pid).toBe(agent.pid)
  },
)

test(
  'a runner that died while Othrys was away takes its agent along, and the cut turn resumes once',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Lose the runner [hold:lost-runner]',
    })
    const { pid: runner } = (await runners())[0]!
    await othrys.restart({
      whileStopped: async () => {
        process.kill(
          runner,
          'SIGKILL',
        )
        await gone({ pid: runner })
      },
      restored: { id: titan.id },
    })
    const resumed = await until({
      what: 'the agent to be started again',
      check: () => heard().find(({
        thread,
        pid,
      }) => thread === agent.thread && pid !== agent.pid),
    })
    expect(resumed.input).toContain('An Othrys server restart cut your last turn')
    expect(await alive({ pid: agent.pid })).toBe(false)
    expect(heardWith({ text: 'server restart cut your last turn' }).filter(({ thread }) => thread === agent.thread)).toHaveLength(1)
  },
)

test(
  'Stop everything ends an agent that went through a restart',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work until everything stops [hold:never]',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(await alive({ pid: agent.pid })).toBe(true)
    await titan.owner({ args: ['pause'] })
    await gone({ pid: agent.pid })
  },
)

test(
  'agents outlive a crash of Othrys, and a full quit of the next one ends them',
  async () => {
    const titan = await othrys.titan()
    const servers: ChildProcess[] = []
    onTestFinished(async () => {
      for (const server of servers) {
        server.kill('SIGKILL')
      }

      await othrys.restart()
    })

    const serve = async () => {
      const server = spawn(
        process.execPath,
        [
          CLI,
          'serve',
          '--port',
          '0',
        ],
        { stdio: 'ignore' },
      )
      servers.push(server)
      await until({
        what: 'the Othrys process to serve the Titan',
        check: async () => {
          const info = existsSync(inHome({ name: 'server.json' })) ? JSON.parse(readFileSync(
            inHome({ name: 'server.json' }),
            'utf8',
          )) as {
            pid: number
            port: number
          } : undefined

          if (info?.pid !== server.pid) {
            return false
          }

          const health = await fetch(`http://127.0.0.1:${info!.port}/health`).catch(() => undefined)
          const { titans } = await health?.json() as { titans?: string[] }

          return titans?.includes(titan.id)
        },
      })

      return server
    }

    await othrys.stop()
    const first = await serve()
    const agent = await tell({
      titan,
      text: 'Outlive a crash [hold:through-crash]',
    })
    first.kill('SIGKILL')
    const second = await serve()
    expect(await alive({ pid: agent.pid })).toBe(true)
    letGo({ hold: 'through-crash' })
    await until({
      what: 'the turn to end in the records',
      check: () => endsSaved({ titan }).length === 1,
    })
    const next = await tell({
      titan,
      text: 'Still there after the crash?',
    })
    expect(next.pid).toBe(agent.pid)

    second.kill('SIGTERM')
    await gone({ pid: agent.pid })
    expect(heard().filter(({ thread }) => thread === agent.thread)).toHaveLength(2)
  },
)

test(
  'after an upgrade a turn goes on in the old runner, and the next message moves the agent to the new one',
  async () => {
    await othrys.restart({ runnerVersion: 'before' })
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Go on through an upgrade [hold:through-upgrade]',
    })
    expect(await runners()).toEqual([expect.objectContaining({ version: 'before' })])
    const old = (await runners())[0]!

    await othrys.restart({
      runnerVersion: 'after',
      restored: { id: titan.id },
    })
    expect(await alive({ pid: agent.pid })).toBe(true)
    letGo({ hold: 'through-upgrade' })
    await until({
      what: 'the turn to end in the records',
      check: () => endsSaved({ titan }).length === 1,
    })
    await gone({ pid: agent.pid })
    await gone({ pid: old.pid })

    const next = await tell({
      titan,
      text: 'Go on in the new runner',
    })
    expect(next.thread).toBe(agent.thread)
    expect(await runners()).toEqual([
      {
        pid: expect.any(Number),
        version: 'after',
        agents: 1,
      },
    ])
    const check = await titan.owner({
      args: [
        'setup',
        'check',
      ],
    }).catch((error: Error) => ({ runner: error.message }))
    expect(check.runner).toContain('after (process ')
    await othrys.restart({ restored: { id: titan.id } })
  },
)

async function startWorker({
  titan,
  key,
  brief,
}: {
  titan: Titan
  key: string
  brief: string
}) {
  await titan.owner({
    args: [
      'task',
      'create',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      titan.folder({ name: key }),
      '--brief',
      brief,
      '--harness',
      'codex',
    ],
  })

  return await until({
    what: `the worker of ${key} to hear its brief`,
    check: () => heardWith({ text: brief })[0],
  })
}

test(
  'a worker goes on through a restart, hears a message sent before and one sent after it once each, and ends with its task',
  async () => {
    const titan = await othrys.titan()
    const key = 'through'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Work on this for a while [hold:worker-through]',
    })
    const say = ({ text }: { text: string }) => titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        text,
        '--actor',
        'titan',
      ],
    })
    await say({ text: 'Said before the restart' })
    await until({
      what: 'the first message to reach the worker',
      check: () => heardWith({ text: 'Said before the restart' })[0],
    })
    await othrys.restart({ restored: { id: titan.id } })
    await say({ text: 'Said after the restart' })
    await until({
      what: 'the second message to reach the worker',
      check: () => heardWith({ text: 'Said after the restart' })[0],
    })
    expect(heardWith({ text: 'Said before the restart' })).toHaveLength(1)
    expect(heardWith({ text: 'Said after the restart' })).toHaveLength(1)
    expect(heardWith({ text: 'Said after the restart' })[0]!.pid).toBe(worker.pid)
    expect(await alive({ pid: worker.pid })).toBe(true)

    await titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
    await gone({ pid: worker.pid })
  },
)

// Answers every connection in frames of a later Othrys.
const UNKNOWN_RUNNER = `const server = require('node:net').createServer(socket => {
  socket.on('error', () => {})
  socket.once('data', () => socket.write(JSON.stringify({ type: 'welcome', protocol: 999, version: 'later', sessions: [] }) + '\\n'))
})
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port })))`

test(
  'a runner whose frames Othrys does not know is stopped, and the next message starts one it knows',
  async () => {
    const titan = await othrys.titan()
    let unknown = 0
    await othrys.restart({
      whileStopped: async () => {
        const started = await startProcess({
          name: 'runner/later',
          command: [
            process.execPath,
            '-e',
            UNKNOWN_RUNNER,
            '--',
          ],
          checksum: 'later',
          signal: new AbortController().signal,
        })
        unknown = started.pid
      },
      restored: { id: titan.id },
    })
    await gone({ pid: unknown })
    await tell({
      titan,
      text: 'Is anybody there?',
    })
    expect(await runners()).toHaveLength(1)
  },
)

test(
  'a worker whose turn ended while Othrys was away can be written to, and a message it never got is handed over',
  async () => {
    const titan = await othrys.titan()
    const key = 'ended-away'
    const worker = await startWorker({
      titan,
      key,
      brief: 'Finish while Othrys is away [hold:worker-away]',
    })
    const task = await titan.task({ key })
    await othrys.restart({
      whileStopped: async () => {
        // An instruction Othrys saved and did not hand over before it stopped.
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => enqueueSteering({
            writer,
            ref: task.id,
            id: `${titan.id}-instruction`,
            text: 'Saved but never rung',
            source: 'titan',
            meta: {
              actor: 'titan',
              at: '2026-01-01T00:00:00.000Z',
            },
          }),
        })
        letGo({ hold: 'worker-away' })
        await until({
          what: 'the worker\'s turn to end without Othrys',
          check: () => readFileSync(
            worker.transcript,
            'utf8',
          ).includes('task_complete'),
        })
      },
      restored: { id: titan.id },
    })
    const rung = await until({
      what: 'the saved instruction to reach the worker',
      check: () => heardWith({ text: 'Saved but never rung' })[0],
    })
    expect(rung.pid).toBe(worker.pid)
    await until({
      what: 'the worker to finish what it was told',
      check: async () => (await titan.task({ key })).status !== 'running',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(heardWith({ text: 'Saved but never rung' })).toHaveLength(1)
    expect(heardWith({ text: 'Finish while Othrys is away' })).toHaveLength(1)
    expect(await alive({ pid: worker.pid })).toBe(true)
  },
)
