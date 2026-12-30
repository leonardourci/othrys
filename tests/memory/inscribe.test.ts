// Runs for: apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/titan, apps/server/workers, skills
// Holds: inscribe sweep bounds, explicit compact commands, and manual pass failure and recovery.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { memoryPath } from '#memory/files.ts'
import { loadTitan } from '#store/store.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const ANY_ASK = 'Run the inscribe skill now'
const COMMAND_ASK = 'Run the inscribe skill now: the owner sent /inscribe-compact'

const queue = ({ titan }: { titan: Titan }) => othrys.home().scopes[titan.id]?.queue?.chat

const idle = ({ titan }: { titan: Titan }) => until({
  what: 'Titan to finish its turns',
  check: () => {
    const current = queue({ titan })

    return current !== undefined && !current.working && !current.holding
  },
})

const finishedCompactions = ({ titan }: { titan: Titan }) => (loadTitan({
  titanId: titan.id,
}).state.historyMilestones ?? [])
  .filter(item => item.kind === 'compaction' && item.state === 'finished').length

const compact = async ({ titan }: { titan: Titan }) => {
  const text = '/compact'
  const before = finishedCompactions({ titan })
  othrys.claude.plan({
    titan: titan.id,
    text,
    compacting: true,
    compactTo: 100,
  })
  await titan.chat({ text })
  await until({
    what: 'the compaction to finish',
    check: () => finishedCompactions({ titan }) > before,
  })
  await idle({ titan })
}

const send = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'titan',
    'send',
    '--text',
    text,
  ],
})

const asked = ({
  session,
  ask,
}: {
  session: AgentSession
  ask: string
}) => session.received.filter(text => text.includes(ask)).length

test(
  'an inscribe pass sweeps from the last inscribe across compactions, or from the log\'s start when there is none',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Before any inscribe' })
    await idle({ titan })
    await compact({ titan })

    const first = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
        '--key',
        'origin',
      ],
    })
    expect(first).toMatchObject({
      historySince: 'origin',
      after: 0,
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(first.through),
      ],
    })
    await compact({ titan })

    expect(await titan.ownerRefused({
      args: [
        'titan',
        'inscribe',
        'start',
        '--through',
        '0',
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })

    const failed = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'fail',
        '--key',
        String(failed.milestone),
      ],
    })

    const second = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(second).toMatchObject({
      historySince: first.milestone,
      after: first.through,
    })
  },
)

test(
  'a short session and a new session after an agent change do not ask Titan to inscribe',
  async () => {
    const titan = await othrys.titan()
    const first = await titan.chat({ text: 'Before anything inscribes' })
    await idle({ titan })

    await titan.chat({ text: 'Continue the short conversation' })
    await idle({ titan })
    await titan.chat({ text: 'Another short input' })
    await idle({ titan })

    const page = await titan.page()
    expect((await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'claude',
          model: 'sonnet',
        }),
      ],
    })).type).toBe('receipt')
    page.close()
    const second = await titan.chat({ text: 'After the agent change' })
    expect(second).not.toBe(first)
    await idle({ titan })
    await titan.chat({ text: 'Later in the new session' })
    await idle({ titan })

    expect(asked({
      session: first,
      ask: ANY_ASK,
    })).toBe(0)
    expect(asked({
      session: second,
      ask: ANY_ASK,
    })).toBe(0)
  },
)

test(
  '/inscribe-compact holds later messages and requires its own successful pass, while an earlier standalone save still compacts',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Settle how releases work' })
    await idle({ titan })
    const compacts = () => session.received.filter(text => text === '/compact').length
    const held = () => queue({ titan })?.compactInputs.map(input => input.text)
    const askTurn = () => othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      hold: true,
    })

    const inscribe = async ({ ending }: { ending: 'finish' | 'fail' }) => {
      const pass = await titan.owner({
        args: [
          'titan',
          'inscribe',
          'start',
        ],
      })
      await titan.owner({
        args: ending === 'finish' ? [
          'titan',
          'inscribe',
          'finish',
          '--through',
          String(pass.through),
        ] : [
          'titan',
          'inscribe',
          'fail',
          '--error',
          'The sweep could not read the log',
        ],
      })
    }

    const finishing = askTurn()
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'Titan to be asked to inscribe',
      check: () => asked({
        session,
        ask: COMMAND_ASK,
      }) === 1,
    })
    const behind = 'Sent while the pass runs'
    await send({
      titan,
      text: behind,
    })
    await until({
      what: 'the message to wait behind the command',
      check: () => held()?.join() === `/inscribe-compact,${behind}`,
    })
    expect(compacts()).toBe(0)

    await inscribe({ ending: 'finish' })
    finishing.release()
    await until({
      what: 'the message behind the command to reach Titan',
      check: () => session.received.some(text => text.endsWith(behind)),
    })
    const askIndex = session.received.findIndex(text => text.includes(COMMAND_ASK))
    const compactIndex = session.received.indexOf('/compact')
    const behindIndex = session.received.findIndex(text => text.endsWith(behind))
    expect(compacts()).toBe(1)
    expect(askIndex).toBeLessThan(compactIndex)
    expect(compactIndex).toBeLessThan(behindIndex)
    await idle({ titan })

    const earlierPass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    const failing = askTurn()
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'Titan to be asked to inscribe again',
      check: () => asked({
        session,
        ask: COMMAND_ASK,
      }) === 2,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--key',
        String(earlierPass.milestone),
        '--through',
        String(earlierPass.through),
      ],
    })
    await inscribe({ ending: 'fail' })
    failing.release()
    const failure = () => loadTitan({ titanId: titan.id }).state.titanMessages
      ?.findLast(message => message.text === '/inscribe-compact')?.failure
    await until({
      what: 'the command to fail with the pass\'s error',
      check: () => failure() !== undefined,
    })
    expect(failure()).toContain('The sweep could not read the log')
    await until({
      what: 'the failed command to leave the queue',
      check: () => held()?.length === 0,
    })
    await until({
      what: 'the earlier standalone save to compact after the failed command',
      check: () => finishedCompactions({ titan }) === 2,
    })
    await idle({ titan })
    expect(compacts()).toBe(2)

    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'the command to fail when the ask turn ends without a pass',
      check: () => failure()?.includes('without finishing an inscribe pass') === true,
    })
    expect(compacts()).toBe(2)
    await nextMessageArrives({ titan })
  },
)

test(
  'a turn that ends after Titan took the inscribe ask, before the ask\'s own turn starts, does not fail /inscribe-compact, and the pass that follows still compacts',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan the archive' })
    await idle({ titan })
    const state = () => loadTitan({ titanId: titan.id }).state
    const failure = () => state().titanMessages
      ?.findLast(message => message.text === '/inscribe-compact')?.failure

    const asking = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      hold: true,
      earlierTurnEndsBeforeReceivingInput: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    const finishedTurn = () => state().sessions?.[state().config?.titan.session ?? '']?.turnFinishedSeq
    const before = finishedTurn()
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'Titan to take the ask',
      check: () => asked({
        session,
        ask: COMMAND_ASK,
      }) === 1,
    })
    await until({
      what: 'the earlier turn to end before the ask\'s own turn reports anything',
      check: () => finishedTurn() !== before && queue({ titan })?.working === false,
    })
    const pass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(failure()).toBeUndefined()

    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(pass.through),
      ],
    })
    asking.release()
    await until({
      what: 'the compaction to follow the pass',
      check: () => session.received.includes('/compact'),
    })
    expect(failure()).toBeUndefined()
  },
)

const titanHeard = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => [
  ...othrys.claude.sessions,
  ...othrys.codex.sessions,
].some(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan'
  && session.received.some(input => input.includes(text)))

const nextMessageArrives = async ({ titan }: { titan: Titan }) => {
  const text = `Go on with the archive ${randomUUID()}`
  await send({
    titan,
    text,
  })
  await until({
    what: 'the next message to reach Titan',
    check: () => titanHeard({
      titan,
      text,
    }),
  })
}

const lastCommand = ({ titan }: { titan: Titan }) => {
  const { titanMessages } = loadTitan({ titanId: titan.id }).state

  return titanMessages?.findLast(message => message.text === '/inscribe-compact')
}

test(
  'an /inscribe-compact whose request the agent refuses fails, and the next message reaches Titan',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      refuse: true,
    })
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'the agent to refuse the request',
      check: () => titanHeard({
        titan,
        text: COMMAND_ASK,
      }),
    })
    await nextMessageArrives({ titan })
    expect(lastCommand({ titan })?.failure).toContain('did not compact')
  },
)

test(
  'an /inscribe-compact stopped before Titan took its request is taken back, and the next message reaches Titan',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan the shelves' })
    await idle({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Sort the boxes',
      hold: true,
      earlierTurnEndsBeforeReceivingInput: true,
    })
    await titan.chat({ text: 'Sort the boxes' })
    await idle({ titan })
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'the request to wait inside the session',
      check: () => session.arrivedPrompts?.some(text => text.includes(COMMAND_ASK)) === true,
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await nextMessageArrives({ titan })
    expect(asked({
      session,
      ask: COMMAND_ASK,
    })).toBe(0)
    expect(lastCommand({ titan })?.stopped).toBe(true)
  },
)

test(
  'Stop takes back an /inscribe-compact that waits for the running turn, and the message behind it',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Open the granary' })
    await idle({ titan })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Weigh the grain',
      hold: true,
    })
    await titan.chat({ text: 'Weigh the grain' })
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await send({
      titan,
      text: 'Then sweep the floor',
    })
    await until({
      what: 'both to wait',
      check: () => queue({ titan })?.compactInputs.length === 2,
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await nextMessageArrives({ titan })
    expect(asked({
      session,
      ask: COMMAND_ASK,
    })).toBe(0)
    expect(titanHeard({
      titan,
      text: 'Then sweep the floor',
    })).toBe(false)
    expect(lastCommand({ titan })?.stopped).toBe(true)
  },
)

test(
  'Stop takes back an /inscribe-compact whose request is on its way, and the next message reaches Titan',
  async () => {
    const titan = await othrys.titan()
    await titan.chat({ text: 'Sweep the hall' })
    await idle({ titan })
    const held: (() => void)[] = []
    const immediates = vi.spyOn(
      globalThis,
      'setImmediate',
      // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
    ).mockImplementation(((run: () => void) => {
      held.push(run)
    }) as unknown as typeof setImmediate)
    onTestFinished(() => immediates.mockRestore())
    const sent = send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'the command to wait for its save',
      check: () => {
        const { cards } = loadTitan({ titanId: titan.id }).state
        const waits = cards.$titan?.compaction?.inputs.length === 1

        if (!waits) {
          held.shift()?.()
        }

        return waits
      },
    })
    await sent
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    immediates.mockRestore()

    for (const run of held) {
      run()
    }

    await nextMessageArrives({ titan })
    expect(titanHeard({
      titan,
      text: COMMAND_ASK,
    })).toBe(false)
    expect(lastCommand({ titan })?.stopped).toBe(true)
  },
)

test(
  'an /inscribe-compact whose request a restart cuts is asked for again, and the next message reaches Titan',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan the reading room' })
    await idle({ titan })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
      hold: true,
    })
    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'Titan to be asked to inscribe',
      check: () => asked({
        session,
        ask: COMMAND_ASK,
      }) === 1,
    })
    await othrys.restart({ restored: titan })
    await nextMessageArrives({ titan })
    const requests = othrys.claude.sessions.filter(({ env }) => env.OTHRYS_TITAN === titan.id)
      .reduce(
        (
          count,
          session,
        ) => count + asked({
          session,
          ask: COMMAND_ASK,
        }),
        0,
      )
    expect(requests).toBe(2)
    expect(lastCommand({ titan })?.failure).toContain('did not compact')
  },
)

test(
  'inscribe start and finish report the memory each session starts with against its limit',
  async () => {
    const titan = await othrys.titan()
    const own = memoryPath({ file: `titans/${titan.id}.md` })
    const files = [
      'memory/owner.md',
      `titans/${titan.id}/memory.md`,
    ]
    mkdirSync(
      dirname(own),
      { recursive: true },
    )
    writeFileSync(
      own,
      'x'.repeat(30_000),
    )

    const started = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    expect(started.memory).toContainEqual(expect.objectContaining(
      {
        files,
        tokens: 10_000,
        limit: 7500,
        over: true,
      },
    ))

    writeFileSync(
      own,
      'x'.repeat(300),
    )
    const finished = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(started.through),
      ],
    })
    expect(finished.memory).toContainEqual(expect.objectContaining(
      {
        files,
        tokens: 100,
        over: false,
      },
    ))
  },
)

test.each([
  { ending: 'finish' },
  { ending: 'fail' },
  { ending: 'unfinished' },
  { ending: 'no pass' },
] as const)(
  'a typed /compact saves first and still compacts after a $ending pass',
  async ({ ending }) => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Remember the release preference' })
    await idle({ titan })
    const ask = 'Run the inscribe skill now: the owner sent /compact'
    const saving = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(ask),
      hold: true,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await send({
      titan,
      text: '/compact',
    })
    await until({
      what: 'the save request before compact',
      check: () => session.received.some(text => text.includes(ask)),
    })
    expect(finishedCompactions({ titan })).toBe(0)

    if (ending !== 'no pass') {
      const pass = await titan.owner({
        args: [
          'titan',
          'inscribe',
          'start',
        ],
      })

      if (ending !== 'unfinished') {
        await titan.owner({
          args: ending === 'finish'
            ? [
              'titan',
              'inscribe',
              'finish',
              '--through',
              String(pass.through),
            ]
            : [
              'titan',
              'inscribe',
              'fail',
              '--error',
              'Cannot save memory',
            ],
        })
      }
    }

    saving.release()
    await until({
      what: 'compaction after the save attempt',
      check: () => finishedCompactions({ titan }) === 1,
    })
    await idle({ titan })
    expect(session.received.filter(text => text === '/compact')).toHaveLength(1)
    const before = session.received.findIndex(text => text.includes(ask))
    expect(before).toBeLessThan(session.received.indexOf('/compact'))
    const passes = loadTitan({ titanId: titan.id }).state.historyMilestones ?? []
    const saved = passes.some(pass => pass.kind === 'inscribe' && pass.state === 'finished')
    expect(saved).toBe(ending === 'finish')
  },
)

test(
  'a successful standalone inscribe compacts once after the turn, but a failed save does not',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Remember standalone preferences' })
    await idle({ titan })
    const saving = othrys.claude.plan({
      titan: titan.id,
      text: 'Save memory now',
      hold: true,
    })
    await send({
      titan,
      text: 'Save memory now',
    })
    await until({
      what: 'the save turn',
      check: () => session.received.some(text => text.includes('Save memory now')),
    })
    const pass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      compactTo: 100,
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(pass.through),
      ],
    })
    expect(finishedCompactions({ titan })).toBe(0)
    saving.release()
    await until({
      what: 'standalone save to compact',
      check: () => finishedCompactions({ titan }) === 1,
    })
    await idle({ titan })
    await othrys.restart({ restored: titan })
    await titan.chat({ text: 'Continue after the save' })
    await idle({ titan })
    const failed = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'fail',
        '--key',
        String(failed.milestone),
        '--error',
        'Save failed',
      ],
    })
    await titan.chat({ text: 'Continue after the failed save' })
    await idle({ titan })
    expect(finishedCompactions({ titan })).toBe(1)
  },
)
