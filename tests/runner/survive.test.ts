// Runs for: apps/server/runner, apps/server/workers, apps/server/titan, apps/server/messages, apps/server/app
// Holds: Titan's agent in the runner through a restart, a crash and a stop of Othrys, with real processes on both sides.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { startProcess } from '#programs/process.ts'
import { settingsPath } from '#settings/file.ts'
import { applyDecision } from '#store/decision.ts'
import { closeNativeHomes } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { CLI, othrys as sendCommand, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { alive, forgetHeard, gone, health, heard, heardWith, inHome, letGo, startWithRunnerAgents } from '../setup/runner-agents.ts'
import { editSettings } from '../setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})

afterEach(forgetHeard)

const stopsThatGaveUp = ({ titan }: { titan: Titan }) => readdirSync(inHome({ name: 'logs' }))
  .filter(name => name.endsWith('.jsonl'))
  .flatMap(name => readFileSync(
    inHome({
      name: join(
        'logs',
        name,
      ),
    }),
    'utf8',
  ).split('\n'))
  .filter(line => line.includes('"gave-up"') && line.includes(titan.id))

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

const activity = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id })
  .state.cards[TITAN_CARD]?.sessionActivity

const finished = ({ titan }: { titan: Titan }) => until({
  what: 'Titan\'s turn to be recorded as finished',
  check: () => activity({ titan }) === 'finished',
})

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

const runners = async () => (await health({ othrys })).runners

const received = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => loadTitan({ titanId: titan.id }).state.titanMessages
  ?.find(message => message.text === text)?.received

test(
  'a turn goes on while Othrys restarts, ends once in the records, and the same agent hears the next message',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work through a restart [hold:through-restart]',
    })
    await othrys.restart({ restored: { id: titan.id } })
    expect(stopsThatGaveUp({ titan })).toEqual([])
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
    expect(heardWith({ text: 'server restart cut your last turn' })).toEqual([])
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

// KEEP: The first line the agent wrote is younger than its session.
const wroteAt = ({ agent }: { agent: { transcript: string } }) => until({
  what: 'the agent to write its first line',
  check: () => {
    const [
      line,
      ...others
    ] = existsSync(agent.transcript) ? readFileSync(
      agent.transcript,
      'utf8',
    ).split('\n') : []

    return others.length ? (JSON.parse(line!) as { timestamp: string }).timestamp : undefined
  },
})

const save = ({
  writer,
  id,
  text,
  at,
  awaitsReceipt = true,
}: {
  writer: Writer
  id: string
  text: string
  at: string
  awaitsReceipt?: boolean
}) => applyDecision({
  writer,
  decision: titanEvent({
    state: writer.state,
    cardId: TITAN_CARD,
    meta: {
      actor: 'cli',
      at,
      id,
    },
    change: {
      type: 'titan.message',
      data: {
        text,
        titan: writer.state.config!.titan.id,
        action: 'send',
        ...awaitsReceipt ? { awaitsReceipt } : {},
      },
    },
  }),
})

test(
  'a message that came after a stop of Titan began arrives once, and a command of Othrys is not run again',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Start this conversation',
    })
    const at = await wroteAt({ agent })
    const late = 'This one came after the stop began'
    await othrys.restart({
      whileStopped: () => withWriter({
        titanId: titan.id,
        fn: ({ writer }) => {
          save({
            writer,
            id: `${titan.id}-upgrade`,
            text: '/upgrade',
            at,
          })
          applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              cardId: TITAN_CARD,
              meta: {
                actor: 'othrys',
                at,
              },
              change: {
                type: 'titan.operation',
                data: {
                  id: `${titan.id}-restart`,
                  kind: 'restart',
                  state: 'started',
                },
              },
            }),
          })
          save({
            writer,
            id: `${titan.id}-late`,
            text: late,
            at,
          })
        },
      }),
      restored: { id: titan.id },
    })
    await until({
      what: 'the late message to reach the agent',
      check: () => heardWith({ text: late })[0],
    })
    const next = await tell({
      titan,
      text: 'After the late one',
    })
    expect(next.pid).toBe(agent.pid)
    expect(heardWith({ text: late })).toHaveLength(1)
    expect(loadTitan({ titanId: titan.id }).state.upgrades ?? []).toEqual([])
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
  'an agent that an older Othrys ended, with its turn, leaves no failed turn behind, and the next message starts a new one',
  async () => {
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work until an older Othrys starts [hold:older]',
    })
    await othrys.restart({
      // KEEP: What an Othrys without a runner leaves: it stops the agent and finishes the turn itself.
      whileStopped: async () => {
        process.kill(
          agent.pid,
          'SIGKILL',
        )
        await gone({ pid: agent.pid })
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => {
            const card = writer.state.cards[TITAN_CARD]!
            const session = writer.state.sessions![`codex:${agent.thread}`]!
            applyDecision({
              writer,
              decision: decideSessionFacts({
                state: writer.state,
                session,
                task: card,
                fields: {
                  agent: card.agent!,
                  activity: 'finished',
                },
                meta: {
                  actor: 'othrys',
                  // KEEP: Othrys ignores an activity older than the session's last one.
                  at: session.activityObservedAt!,
                },
              }),
            })
            expect(writer.state.cards[TITAN_CARD]!.sessionActivity).toBe('finished')
          },
        })
      },
      restored: { id: titan.id },
    })
    const next = await tell({
      titan,
      text: 'Back in the new version',
    })
    expect(next.thread).toBe(agent.thread)
    await finished({ titan })
    expect(endsSaved({ titan })).toHaveLength(1)
    const { titanMessages } = loadTitan({ titanId: titan.id }).state
    expect(titanMessages?.map(message => message.text)).toEqual([
      'Work until an older Othrys starts [hold:older]',
      'Back in the new version',
    ])
    expect(heard().filter(({ thread }) => thread === agent.thread)).toHaveLength(2)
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
  'turning the setting off stops the runner and its agent at the next start',
  async () => {
    const setRunner = ({ on }: { on: boolean }) => editSettings({
      change: ({ document }) => {
        document.global.agentsInRunner = on
      },
    })
    onTestFinished(async () => {
      setRunner({ on: true })
      await othrys.restart()
    })
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Work until the setting is off [hold:setting-off]',
    })
    const { pid: runner } = (await runners())[0]!
    setRunner({ on: false })
    await othrys.restart({ restored: { id: titan.id } })
    await gone({ pid: runner })
    await gone({ pid: agent.pid })
  },
)

function realProcesses({ titan }: { titan: Titan }) {
  const servers: ChildProcess[] = []
  onTestFinished(async () => {
    for (const server of servers) {
      server.kill('SIGKILL')
    }

    await Promise.all(servers.map(server => gone({ pid: server.pid! })))
    await othrys.restart()
  })

  return async () => {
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
}

test.each([
  {
    home: 'never set it',
    runner: true,
  },
  {
    home: 'says false',
    runner: false,
  },
  {
    home: 'says false in a file that a start cannot read',
    runner: false,
    broken: true,
  },
])(
  'in a home that $home the agents run in the runner: $runner',
  async ({
    runner,
    broken,
  }) => {
    const titan = await othrys.titan()
    const serve = realProcesses({ titan })
    await othrys.stop()
    const before = readFileSync(settingsPath())
    onTestFinished(() => writeFileSync(
      settingsPath(),
      before,
    ))
    editSettings({
      change: ({ document }) => {
        if (runner) {
          delete (document.global as Partial<typeof document.global>).agentsInRunner
        } else {
          document.global.agentsInRunner = false
        }
      },
    })
    const right = readFileSync(
      settingsPath(),
      'utf8',
    )

    writeFileSync(
      settingsPath(),
      broken ? right.replace(
        ',\n',
        '\n',
      ) : right,
    )
    const server = await serve()
    writeFileSync(
      settingsPath(),
      right,
    )
    const agent = await tell({
      titan,
      text: 'Where do you run? [hold:where]',
    })
    expect(agent.parent === server.pid).toBe(!runner)
    server.kill('SIGUSR2')
    await gone({ pid: server.pid! })
    expect(await alive({ pid: agent.pid })).toBe(runner)

    const next = await serve()
    next.kill('SIGTERM')
    await gone({ pid: next.pid! })
    await gone({ pid: agent.pid })
  },
)

test(
  'agents outlive a crash of Othrys, and a full quit of the next one ends them',
  async () => {
    const titan = await othrys.titan()
    const serve = realProcesses({ titan })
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
  'after a crash a new Othrys process hands over the message that was lost just before, once, and never an old one without a receipt',
  async () => {
    const titan = await othrys.titan()
    const serve = realProcesses({ titan })
    await othrys.stop()
    const first = await serve()
    const agent = await tell({
      titan,
      text: 'Stay busy [hold:busy]',
    })
    const at = await wroteAt({ agent })
    first.kill('SIGKILL')
    await gone({ pid: first.pid! })
    const lost = 'Saved, and then Othrys died'
    const old = 'Sent before Othrys kept receipts'
    const longAgo = '2025-12-16T12:17:31.497Z'
    // KEEP: What this process read before the other one wrote is out of date.
    await closeNativeHomes()
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => {
        save({
          writer,
          id: `${titan.id}-old`,
          text: old,
          at: longAgo,
          awaitsReceipt: false,
        })
        // KEEP: The first message of each Titan session is the only one whose hand-over the log holds.
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              actor: 'cli',
              at: longAgo,
              id: `${titan.id}-old:hosted`,
            },
            change: {
              type: 'titan.configured',
              data: writer.state.config!,
            },
          }),
        })
        save({
          writer,
          id: `${titan.id}-lost`,
          text: lost,
          at,
        })
      },
    })
    await closeNativeHomes()
    const second = await serve()
    const again = await until({
      what: 'the lost message to reach the agent',
      check: () => heardWith({ text: lost })[0],
    })
    expect(again.pid).toBe(agent.pid)
    letGo({ hold: 'busy' })
    await until({
      what: 'the turn to end in the records',
      check: () => endsSaved({ titan }).length > 0,
    })

    second.kill('SIGKILL')
    await gone({ pid: second.pid! })
    await serve()
    await tell({
      titan,
      text: 'Still the same agent',
    })
    expect(heardWith({ text: lost })).toHaveLength(1)
    expect(heardWith({ text: old })).toEqual([])
  },
)

test(
  'after an upgrade a turn goes on in the old runner, and the next message moves the agent to the new one',
  async () => {
    onTestFinished(() => othrys.restart())
    await othrys.restart({ runnerVersion: 'before' })
    const titan = await othrys.titan()
    const agent = await tell({
      titan,
      text: 'Go on through an upgrade [hold:through-upgrade]',
    })
    expect(await runners()).toEqual([expect.objectContaining({ version: 'before' })])
    const old = (await runners())[0]!

    await titan.owner({
      args: [
        'send',
        '--text',
        'Queued across the upgrade',
        '--queue',
      ],
    })

    await othrys.restart({
      runnerVersion: 'after',
      restored: { id: titan.id },
    })
    expect(await alive({ pid: agent.pid })).toBe(true)
    letGo({ hold: 'through-upgrade' })
    await until({
      what: 'the turn to end in the records',
      check: () => endsSaved({ titan }).length >= 1,
    })
    await gone({ pid: agent.pid })
    await gone({ pid: old.pid })
    const queued = await until({
      what: 'the queued message to reach the resumed conversation',
      check: () => heardWith({ text: 'Queued across the upgrade' })[0],
    })
    expect(queued.thread).toBe(agent.thread)
    expect(queued.parent).not.toBe(old.pid)
    expect(heardWith({ text: 'Queued across the upgrade' })).toHaveLength(1)

    const next = await tell({
      titan,
      text: 'Go on in the new runner',
    })
    expect(next.thread).toBe(agent.thread)
    await gone({ pid: agent.pid })
    await gone({ pid: old.pid })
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

    await finished({ titan })
    await othrys.restart({
      runnerVersion: 'before',
      restored: { id: titan.id },
    })
    const back = await tell({
      titan,
      text: 'Continue after going back',
    })
    expect(back.thread).toBe(agent.thread)
    expect(back.parent).not.toBe(next.parent)
    expect(heardWith({ text: 'Go on in the new runner' })).toHaveLength(1)
    expect(heardWith({ text: 'Continue after going back' })).toHaveLength(1)
    expect(heardWith({ text: 'Queued across the upgrade' })).toHaveLength(1)
  },
)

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
