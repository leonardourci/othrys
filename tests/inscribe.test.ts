import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { memoryPath } from '#memory/files.ts'
import { loadTitan } from '#core/store.ts'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type AgentSession, type Othrys, type Titan } from './setup/othrys.ts'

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
  'nothing asks Titan to inscribe on its own: not a plain /compact, a full context window or a new session after an agent change',
  async () => {
    const titan = await othrys.titan()
    const first = await titan.chat({ text: 'Before anything inscribes' })
    await idle({ titan })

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
      what: 'the plain /compact to reach Titan',
      check: () => first.received.includes('/compact'),
    })
    await idle({ titan })

    othrys.claude.plan({
      titan: titan.id,
      text: 'Fill the context',
      window: Math.ceil(othrys.claude.context.used / 0.85),
    })
    await titan.chat({ text: 'Fill the context' })
    await idle({ titan })
    await titan.chat({ text: 'Still full' })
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
  '/inscribe-compact asks for an inscribe pass and compacts only once it finishes, with later messages behind the compaction; a failed pass shows its error and never compacts',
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
    await idle({ titan })
    expect(compacts()).toBe(1)

    await send({
      titan,
      text: '/inscribe-compact',
    })
    await until({
      what: 'the command to fail when the ask turn ends without a pass',
      check: () => failure()?.includes('without finishing an inscribe pass') === true,
    })
    expect(compacts()).toBe(1)
  },
)

test(
  'a turn that ends after Othrys handed Titan the inscribe ask, before the ask\'s own turn starts, does not fail /inscribe-compact, and the pass that follows still compacts',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan the archive' })
    await idle({ titan })
    const state = () => loadTitan({ titanId: titan.id }).state
    const failure = () => state().titanMessages
      ?.findLast(message => message.text === '/inscribe-compact')?.failure

    const busy = othrys.claude.plan({
      titan: titan.id,
      text: 'Sort the old notes',
      hold: true,
    })
    await titan.chat({ text: 'Sort the old notes' })
    // The ask's own turn holds before it reports anything, so Titan looks idle between the two turns.
    const asking = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(COMMAND_ASK),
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
      text: '/inscribe-compact',
    })
    await until({
      what: 'Othrys to hand Titan the ask while its turn runs',
      check: () => Object.keys(state().eventIds)
        .some(id => id.startsWith('inscribe:compact:') && id.endsWith(':hosted')),
    })

    busy.release()
    await until({
      what: 'Titan to take the ask once the running turn ended',
      check: () => asked({
        session,
        ask: COMMAND_ASK,
      }) === 1,
    })
    await until({
      what: 'Titan to look idle between the two turns',
      check: () => queue({ titan })?.working === false,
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

test(
  'inscribe start and finish report the startup memory each session loads against its budget',
  async () => {
    const titan = await othrys.titan()
    const own = memoryPath({ file: `titans/${titan.id}.md` })
    const file = `memory/titans/${titan.id}.md`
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
    expect(started.memory).toMatchObject({
      budget: 7500,
      overBudget: true,
    })
    expect(started.memory.files).toContainEqual({
      file,
      tokens: 10_000,
    })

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
    expect(finished.memory.overBudget).toBe(false)
    expect(started.memory.tokens - finished.memory.tokens).toBe(9900)
    expect(finished.memory.files).toContainEqual({
      file,
      tokens: 100,
    })
  },
)
