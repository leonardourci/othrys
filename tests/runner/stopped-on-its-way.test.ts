// Runs for: apps/server/app, apps/server/messages, apps/server/runner, apps/server/titan, apps/server/workers
// Holds: a message Othrys confirmed reaches Titan and a worker once and in order, whether Othrys stops before, during or after its hand-over, with and without the runner, in the same version and in a new one.
import { once } from 'node:events'
import { appendFileSync } from 'node:fs'
import { connect, createServer, type AddressInfo } from 'node:net'
import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { decideReply } from '#messages/reply-rules.ts'
import { applyDecision } from '#store/decision.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'
import { decideSessionFacts } from '#workers/session-facts.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { until, type Othrys, type Titan } from '../setup/othrys.ts'
import { forgetHeard, heard as heardInRunner, holdOpenings, holdRunnerStart, startWithRunnerAgents } from '../setup/runner-agents.ts'
import { editSettings } from '../setup/settings-file.ts'

const TOLD_TO_GO_ON = 'restarted during your turn'
const TASK_LIST_REPEATING_WORKER_MESSAGES = /<othrys-digest[\s\S]*?<\/othrys-digest>/

const MODES = [
  {
    mode: 'without the runner',
    runner: false,
    next: 'one',
  },
  {
    mode: 'in the runner',
    runner: true,
    next: 'one',
  },
  {
    mode: 'in the runner of an older version',
    runner: true,
    next: 'two',
  },
]

let othrys: Othrys

beforeAll(async () => {
  othrys = await startWithRunnerAgents()
})

afterEach(forgetHeard)

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  const { port } = server.address() as AddressInfo
  await new Promise(resolve => server.close(resolve))

  return port
}

const startIn = async ({ runner }: { runner: boolean }) => {
  editSettings({
    change: ({ document }) => {
      document.global.agentsInRunner = runner
    },
  })
  await othrys.restart({ runnerVersion: 'one' })
}

const heard = ({ text }: { text: string }) => [
  ...othrys.codex.sessions.flatMap(session => session.received),
  ...heardInRunner().map(({ input }) => input),
].map(input => input.replace(
  TASK_LIST_REPEATING_WORKER_MESSAGES,
  '',
)).filter(input => input.includes(text))

const reaches = ({ text }: { text: string }) => until({
  what: `"${text}" to reach an agent`,
  check: () => heard({ text }).length > 0,
})

const card = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => loadTitan({ titanId: titan.id }).state.cards[id]!

const finished = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => until({
  what: `the turn of ${id} to end`,
  check: () => card({
    titan,
    id,
  })?.sessionActivity === 'finished',
})

const tellTitan = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'send',
    '--text',
    text,
  ],
})

const tellWorker = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'task',
    'send',
    'shop',
    '--text',
    text,
    '--harness',
    'codex',
  ],
})

async function restingAgents() {
  const titan = await othrys.titan()
  await tellTitan({
    titan,
    text: `Hello ${titan.id}`,
  })
  await finished({
    titan,
    id: TITAN_CARD,
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--title',
      'Shop',
      '--key',
      'shop',
      '--folder',
      titan.folder({ name: 'shop' }),
      '--brief',
      `Look at the shop of ${titan.id}`,
      '--harness',
      'codex',
    ],
  })
  const { id: worker } = await titan.task({ key: 'shop' })
  await finished({
    titan,
    id: worker,
  })

  return {
    titan,
    worker,
  }
}

const saveOnTheirWay = ({
  titan,
  worker,
  forTitan,
  forWorker,
  at,
}: {
  titan: Titan
  worker: string
  forTitan: string
  forWorker: string
  at: string
}) => withWriter({
  titanId: titan.id,
  fn: ({ writer }) => {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          actor: 'cli',
          at,
          id: `${titan.id}-on-its-way`,
        },
        change: {
          type: 'titan.message',
          data: {
            text: forTitan,
            titan: writer.state.config!.titan.id,
            action: 'send',
            awaitsReceipt: true,
          },
        },
      }),
    })
    const { agent } = writer.state.cards[worker]!
    const session = sessionId({ agent: agent! })
    applyDecision({
      writer,
      decision: decideReply({
        state: writer.state,
        ref: worker,
        data: {
          reply: `${titan.id}-on-its-way-to-worker`,
          state: 'queued',
          route: 'othrys',
          text: forWorker,
          worker: {
            agent: { harness: 'codex' },
            session,
            handedAt: at,
          },
        },
        meta: {
          actor: 'othrys',
          at,
        },
      }),
    })
  },
})

const lastSeen = ({
  titan,
  id,
}: {
  titan: Titan
  id: string
}) => {
  const { agent } = card({
    titan,
    id,
  })

  const { sessions } = loadTitan({ titanId: titan.id }).state

  return sessions![sessionId({ agent: agent! })]!.activityObservedAt!
}

test.each(MODES)(
  'messages saved just before Othrys stops reach Titan and a worker once $mode, before what comes after them',
  async ({
    runner,
    next,
  }) => {
    await startIn({ runner })
    const {
      titan,
      worker,
    } = await restingAgents()
    const toldBefore = heard({ text: TOLD_TO_GO_ON }).length
    const forTitan = `Titan, on its way ${titan.id}`
    const forWorker = `Worker, on its way ${titan.id}`
    const at = lastSeen({
      titan,
      id: worker,
    })
    await othrys.restart({
      runnerVersion: next,
      restored: { id: titan.id },
      whileStopped: async () => {
        await saveOnTheirWay({
          titan,
          worker,
          forTitan,
          forWorker,
          at,
        })
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => {
            const { agent } = writer.state.cards[worker]!
            applyDecision({
              writer,
              decision: decideSessionFacts({
                state: writer.state,
                session: writer.state.sessions![sessionId({ agent: agent! })],
                task: writer.state.cards[worker],
                fields: {
                  agent: agent!,
                  activity: 'working',
                },
                source: {
                  adapter: 'othrys',
                  objectId: agent!.sessionId,
                  observedAt: at,
                },
                meta: {
                  actor: 'othrys',
                  at,
                },
              }),
            })
          },
        })
      },
    })
    const later = `Titan, after it ${titan.id}`
    await tellTitan({
      titan,
      text: later,
    })
    await reaches({ text: later })
    await reaches({ text: forWorker })
    const order = heard({ text: titan.id })
      .filter(input => input.includes(forTitan) || input.includes(later))
    expect(order[0]).toContain(forTitan)
    expect(order.at(-1)).toContain(later)

    await othrys.restart({
      runnerVersion: next,
      restored: { id: titan.id },
    })
    await tellWorker({
      titan,
      text: `Worker, at the end ${titan.id}`,
    })
    await reaches({ text: `Worker, at the end ${titan.id}` })
    expect(heard({ text: forTitan })).toHaveLength(1)
    expect(heard({ text: forWorker })).toHaveLength(1)
    expect(heard({ text: TOLD_TO_GO_ON })).toHaveLength(toldBefore)
  },
)

test.each(MODES.filter(({
  runner,
  next,
}) => !runner || next === 'two'))(
  'messages whose agents Othrys is opening when it stops reach Titan and a worker once $mode',
  async ({
    runner,
    next,
  }) => {
    await startIn({ runner })
    const {
      titan,
      worker,
    } = await restingAgents()
    await othrys.restart({
      runnerVersion: next,
      restored: { id: titan.id },
    })
    console.log(
      'OPENING_BEFORE_GATES',
      JSON.stringify({
        runner,
        titan: titan.id,
        worker,
        sessions: othrys.codex.sessions.map(session => ({
          id: session.id,
          actor: session.env.OTHRYS_ACTOR,
          titan: session.env.OTHRYS_TITAN,
          closed: session.closed,
          received: session.received,
        })),
      }),
    )
    const opening = runner ? holdOpenings() : undefined
    const starts = runner ? [] : [
      othrys.codex.holdStart({ titan: true }),
      othrys.codex.holdStart({ task: worker }),
    ]

    const release = () => {
      opening?.release()
      starts.forEach(start => start.release())
    }

    onTestFinished(release)
    const forTitan = `Titan, while it opens ${titan.id}`
    const forWorker = `Worker, while it opens ${titan.id}`
    await tellTitan({
      titan,
      text: forTitan,
    })
    await tellWorker({
      titan,
      text: forWorker,
    })
    onTestFinished(() => console.log(
      'OPENING_FINAL_GATES',
      JSON.stringify({
        runner,
        titan: titan.id,
        worker,
        gates: starts.map(start => ({
          entered: start.entered(),
          ended: start.ended(),
        })),
        sessions: othrys.codex.sessions.map(session => ({
          id: session.id,
          actor: session.env.OTHRYS_ACTOR,
          titan: session.env.OTHRYS_TITAN,
          closed: session.closed,
          received: session.received,
        })),
      }),
    ))
    await until({
      what: 'both agents to be opening',
      check: () => runner ? opening!.opening() !== undefined && card({
        titan,
        id: worker,
      }).sessionActivity === 'working' : starts.every(start => start.entered()),
    })
    await othrys.restart({
      runnerVersion: next,
      restored: { id: titan.id },
      whileStopped: release,
    })
    await reaches({ text: forTitan })
    await reaches({ text: forWorker })
    await finished({
      titan,
      id: TITAN_CARD,
    })
    await finished({
      titan,
      id: worker,
    })
    expect(heard({ text: forTitan })).toHaveLength(1)
    expect(heard({ text: forWorker })).toHaveLength(1)
  },
)

test(
  'messages whose runner is still starting when Othrys stops reach Titan and a worker once',
  async () => {
    await startIn({ runner: true })
    const {
      titan,
      worker,
    } = await restingAgents()
    const runnerPort = await freePort()
    const setRunnerPort = ({ port }: { port: number }) => editSettings({
      change: ({ document }) => {
        document.global.runnerPort = port
      },
    })
    onTestFinished(() => setRunnerPort({ port: 0 }))
    await othrys.restart({
      runnerVersion: 'two',
      restored: { id: titan.id },
      whileStopped: () => setRunnerPort({ port: runnerPort }),
    })
    // KEEP: Othrys leaves its runner first and closes the Titans last. Hanging up on another computer's runner takes long enough in between for the cut start to be known.
    const otherRunner = connect({
      port: runnerPort,
      host: '127.0.0.1',
      allowHalfOpen: true,
    })
    onTestFinished(() => {
      otherRunner.destroy()
    })
    await once(
      otherRunner,
      'connect',
    )
    const release = holdRunnerStart()
    onTestFinished(release)
    const forTitan = `Titan, while the runner starts ${titan.id}`
    const forWorker = `Worker, while the runner starts ${titan.id}`
    await Promise.all([
      tellTitan({
        titan,
        text: forTitan,
      }),
      tellWorker({
        titan,
        text: forWorker,
      }),
    ])
    await until({
      what: 'Titan and the worker to open their agents',
      check: () => [
        TITAN_CARD,
        worker,
      ].every(id => card({
        titan,
        id,
      }).sessionActivity === 'working'),
    })
    await othrys.restart({
      runnerVersion: 'two',
      restored: { id: titan.id },
      whileStopped: release,
    })
    await reaches({ text: forTitan })
    await reaches({ text: forWorker })
    expect(heard({ text: forTitan })).toHaveLength(1)
    expect(heard({ text: forWorker })).toHaveLength(1)
  },
)

test(
  'a message its agent wrote down before Othrys saved the receipt counts as received and is not sent again',
  async () => {
    await startIn({ runner: false })
    const {
      titan,
      worker,
    } = await restingAgents()
    const forTitan = `Titan, already written ${titan.id}`
    const forWorker = `Worker, already written ${titan.id}`
    const at = lastSeen({
      titan,
      id: worker,
    })
    const transcripts = [
      {
        path: card({
          titan,
          id: TITAN_CARD,
        }).agent!.transcriptPath!,
        text: forTitan,
      },
      {
        path: card({
          titan,
          id: worker,
        }).agent!.transcriptPath!,
        text: forWorker,
      },
    ]
    await othrys.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        await saveOnTheirWay({
          titan,
          worker,
          forTitan,
          forWorker,
          at,
        })

        for (const {
          path,
          text,
        } of transcripts) {
          appendFileSync(
            path,
            `${JSON.stringify({
              type: 'response_item',
              timestamp: at,
              payload: {
                type: 'message',
                role: 'user',
                content: [
                  {
                    type: 'input_text',
                    text,
                  },
                ],
              },
            })}\n`,
          )
        }
      },
    })
    await until({
      what: 'both messages to count as received',
      check: () => {
        const { state } = loadTitan({ titanId: titan.id })
        const toTitan = state.titanMessages?.find(({ text }) => text === forTitan)
        const toWorker = state.cards[worker]?.replies?.find(({ text }) => text === forWorker)

        return toTitan?.received !== undefined && toWorker?.state === 'delivered'
      },
    })
    await tellTitan({
      titan,
      text: `Titan, go on ${titan.id}`,
    })
    await tellWorker({
      titan,
      text: `Worker, go on ${titan.id}`,
    })
    await reaches({ text: `Titan, go on ${titan.id}` })
    await reaches({ text: `Worker, go on ${titan.id}` })
    expect(heard({ text: forTitan })).toEqual([])
    expect(heard({ text: forWorker })).toEqual([])
  },
)

test(
  'a short message is not taken for the same words elsewhere in the conversation, nor for the same message sent before it',
  async () => {
    await startIn({ runner: false })
    const {
      titan,
      worker,
    } = await restingAgents()
    const text = `Go on ${titan.id}`
    const at = lastSeen({
      titan,
      id: worker,
    })
    await tellWorker({
      titan,
      text,
    })
    await reaches({ text })
    await until({
      what: 'the first of the two to be received',
      check: () => card({
        titan,
        id: worker,
      }).replies?.some(reply => reply.text === text && reply.received !== undefined),
    })
    const { transcriptPath } = card({
      titan,
      id: worker,
    }).agent!
    await othrys.restart({
      restored: { id: titan.id },
      whileStopped: async () => {
        appendFileSync(
          transcriptPath!,
          [
            'user',
            'assistant',
          ].map(role => `${JSON.stringify({
            type: 'response_item',
            timestamp: new Date(Date.parse(at) + 60_000).toISOString(),
            payload: {
              type: 'message',
              role,
              content: [
                {
                  type: role === 'user' ? 'input_text' : 'output_text',
                  text: role === 'user' ? `I said: ${text}, please` : text,
                },
              ],
            },
          })}\n`).join(''),
        )
        await saveOnTheirWay({
          titan,
          worker,
          forTitan: `Nothing of interest ${titan.id}`,
          forWorker: text,
          at,
        })
      },
    })
    await until({
      what: 'the second message to reach the worker',
      check: () => heard({ text }).length > 1,
    })
    expect(heard({ text })).toHaveLength(2)
  },
)
