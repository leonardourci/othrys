import { randomUUID } from 'node:crypto'
import { loadTitan } from '#app/store.ts'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const COMPACT_ASK = 'Run the inscribe skill now: the owner sent /compact'
const CONTEXT_ASK = 'Run the inscribe skill now: your context is at'
const RESET_ASK = 'Run the inscribe skill now: your agent changed'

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

const autoCompact = async ({ titan }: { titan: Titan }) => {
  const text = `Compact ${randomUUID()}`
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
    await autoCompact({ titan })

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
    await autoCompact({ titan })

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
  'the owner\'s /compact waits for the inscribe pass Othrys asks for and goes out once it finishes or fails, or once the asked turn ends without one, with later messages behind it',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Settle how releases work' })
    await idle({ titan })
    const held = () => queue({ titan })?.compactInputs.map(input => input.text)
    const compacts = () => session.received.filter(text => text === '/compact').length

    for (const ending of [
      'finish',
      'fail',
    ]) {
      const asks = asked({
        session,
        ask: COMPACT_ASK,
      })
      const askTurn = othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes(COMPACT_ASK),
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
        what: 'Titan to be asked to inscribe before the compaction',
        check: () => asked({
          session,
          ask: COMPACT_ASK,
        }) === asks + 1,
      })
      const behind = `Sent behind the ${ending} /compact`
      await send({
        titan,
        text: behind,
      })
      await until({
        what: 'the message to wait behind the /compact',
        check: () => held()?.join() === `/compact,${behind}`,
      })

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
      await until({
        what: `the /compact to go out once the pass ends with ${ending}`,
        check: () => !held()?.includes('/compact'),
      })

      askTurn.release()
      await until({
        what: 'the message behind the /compact to reach Titan',
        check: () => session.received.some(text => text.endsWith(behind)),
      })
      const compactIndex = session.received.lastIndexOf('/compact')
      const messageIndex = session.received.findIndex(text => text.endsWith(behind))
      expect(compacts()).toBe(ending === 'finish' ? 1 : 2)
      expect(compactIndex).toBeLessThan(messageIndex)
      expect(session.received.filter(text => text.endsWith(behind))).toHaveLength(1)
      await idle({ titan })
    }

    const asks = asked({
      session,
      ask: COMPACT_ASK,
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
      what: 'the /compact to go out after an asked turn that never started a pass',
      check: () => compacts() === 3,
    })
    expect(asked({
      session,
      ask: COMPACT_ASK,
    })).toBe(asks + 1)
    await idle({ titan })

    const pass = await titan.owner({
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
        'finish',
        '--through',
        String(pass.through),
      ],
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
      what: 'the /compact to go out at once after a pass since the last compaction',
      check: () => compacts() === 4,
    })
    expect(asked({
      session,
      ask: COMPACT_ASK,
    })).toBe(asks + 1)
  },
)

test(
  'a second /compact waits behind the first and gets its own inscribe ask after compaction',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Start Titan before sending compactions' })
    await idle({ titan })
    const firstAsk = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMPACT_ASK),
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
      what: 'the first inscribe ask to reach Titan',
      check: () => asked({
        session,
        ask: COMPACT_ASK,
      }) === 1,
    })
    await send({
      titan,
      text: '/compact',
    })
    await until({
      what: 'both compaction commands to be held',
      check: () => queue({ titan })?.compactInputs.length === 2,
    })
    firstAsk.release()

    await until({
      what: 'the second inscribe ask to reach Titan',
      check: () => asked({
        session,
        ask: COMPACT_ASK,
      }) === 2,
    })
    const firstCompact = session.received.indexOf('/compact')
    const secondAsk = session.received.findLastIndex(text => text.includes(COMPACT_ASK))
    expect(firstCompact).toBeGreaterThan(0)
    expect(firstCompact).toBeLessThan(secondAsk)
  },
)

test(
  'a context reading at 80% of its window asks Titan to inscribe once per compaction cycle',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'A small context' })
    await idle({ titan })
    expect(asked({
      session,
      ask: CONTEXT_ASK,
    })).toBe(0)

    const pass = await titan.owner({
      args: [
        'titan',
        'inscribe',
        'start',
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill the context',
      window: Math.ceil(othrys.claude.context.used / 0.85),
    })
    await titan.chat({ text: 'Fill the context' })
    await idle({ titan })
    await titan.chat({ text: 'Full while the pass runs' })
    await idle({ titan })
    expect(asked({
      session,
      ask: CONTEXT_ASK,
    })).toBe(0)
    await titan.owner({
      args: [
        'titan',
        'inscribe',
        'finish',
        '--through',
        String(pass.through),
      ],
    })

    await titan.chat({ text: 'Full once the pass ended' })
    await until({
      what: 'the ask to inscribe before the harness compacts',
      check: () => asked({
        session,
        ask: CONTEXT_ASK,
      }) === 1,
    })
    await idle({ titan })

    await titan.chat({ text: 'Still full' })
    await idle({ titan })
    expect(asked({
      session,
      ask: CONTEXT_ASK,
    })).toBe(1)

    await autoCompact({ titan })
    await titan.chat({ text: 'Full again after the compaction' })
    await until({
      what: 'the ask in the next compaction cycle',
      check: () => asked({
        session,
        ask: CONTEXT_ASK,
      }) === 2,
    })
    await idle({ titan })
    expect(asked({
      session,
      ask: CONTEXT_ASK,
    })).toBe(2)
  },
)

test(
  'a new session after an agent change takes the owner\'s message first, then one ask to inscribe the previous session',
  async () => {
    const titan = await othrys.titan()
    const first = await titan.chat({ text: 'Before the agent change' })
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
    await until({
      what: 'the new session to be asked to inscribe',
      check: () => asked({
        session: second,
        ask: RESET_ASK,
      }) === 1,
    })
    expect(second.received[0]?.endsWith('After the agent change')).toBe(true)
    expect(second.received[1]).toContain(RESET_ASK)

    await titan.chat({ text: 'Later in the new session' })
    await idle({ titan })
    expect(asked({
      session: second,
      ask: RESET_ASK,
    })).toBe(1)
    expect(asked({
      session: first,
      ask: RESET_ASK,
    })).toBe(0)
  },
)
