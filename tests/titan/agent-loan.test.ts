// Runs for: apps/server/titan, apps/server/connection/commands/titan-agent.ts, apps/server/app/server-tick.ts
// Holds: the agent Titan runs on, lent on the owner's word until a time.
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { useFakeClock } from '../setup/clock.ts'
import { agentCli, startOthrys, until, type AgentSession, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

const NOW = '2026-12-24T10:00:00Z'
const LENT_UNTIL = '2026-12-24T14:00:00.000Z'
const AFTER = '2026-12-24T14:01:00Z'
const WORDS = 'use the other account up to 2pm'

let now = Date.parse(NOW)
const timers = new Set<{
  at: number
  fire(): void
}>()
const scheduler = {
  now: () => now,
  schedule: ({ ...timer }: {
    at: number
    fire(): void
  }) => {
    timers.add(timer)

    return () => {
      timers.delete(timer)
    }
  },
}

let app: Othrys
beforeAll(async () => {
  app = await startOthrys({ reminderScheduler: scheduler })
})
beforeEach(() => {
  now = Date.parse(NOW)
})

const messageId = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => loadTitan({ titanId: titan.id }).state.titanMessages!
  .find(message => message.text === text)!.id

const agentNow = async ({ titan }: { titan: Titan }) => await titan.owner({
  args: [
    'titan',
    'agent',
  ],
})

const lines = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id }).state.titanMessages!
  .filter(message => message.actor === 'othrys' && /^Titan (runs|goes|stays)/.test(message.text))
  .map(message => message.text)

const heardOn = ({
  titan,
  harness,
  text,
}: {
  titan: Titan
  harness: 'claude' | 'codex'
  text: string
}) => app[harness].sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)
  .filter(input => input.includes(text))

const settled = ({ session }: { session: AgentSession }) => until({
  what: 'Titan to finish its turn',
  check: () => session.answered === session.received.length,
})

async function allowed() {
  const titan = await app.titan()
  const text = `Feel free, ${WORDS}, thanks`
  const session = await titan.chat({ text })
  await settled({ session })
  const quote = [
    '--ask',
    WORDS,
    '--message',
    messageId({
      titan,
      text,
    }),
  ]
  const lend = async () => (await agentCli({
    titan,
    session,
    args: [
      'titan',
      'agent',
      '--account',
      'codex:test',
      '--until',
      LENT_UNTIL,
      ...quote,
    ],
  })).output

  return {
    titan,
    session,
    quote,
    lend,
  }
}

const restartAt = async ({
  titan,
  clock,
  at,
}: {
  titan: Titan
  clock: ReturnType<typeof useFakeClock>
  at: string
}) => await app.restart({
  restored: titan,
  whileStopped: () => {
    now = Date.parse(at)
    clock.set({ at })
  },
})

test(
  'Titan changes its agent only with words that stand in a message of the owner',
  async () => {
    const {
      titan,
      session,
      quote,
    } = await allowed()
    const agentText = `An agent says ${WORDS}`
    await titan.owner({
      args: [
        'send',
        '--actor',
        'agent:helper-tool',
        '--text',
        agentText,
      ],
    })
    const refusal = async ({ words }: { words: string[] }) => (await titan.as({ session }).refused({
      args: [
        'titan',
        'agent',
        '--account',
        'codex:test',
        ...words,
      ],
    })).code

    expect(await refusal({ words: [] })).toBe('VALIDATION_ERROR')
    expect(await refusal({
      words: [
        '--ask',
        'use it all week',
        ...quote.slice(2),
      ],
    })).toBe('ASK_SOURCE_MISMATCH')
    expect(await refusal({
      words: [
        '--ask',
        WORDS,
        '--message',
        'evt_none',
      ],
    })).toBe('ASK_SOURCE_MISMATCH')
    expect(await refusal({
      words: [
        '--ask',
        WORDS,
        '--message',
        messageId({
          titan,
          text: agentText,
        }),
      ],
    })).toBe('VALIDATION_ERROR')
    expect((await agentNow({ titan })).agent.account).toBe('claude:test')
    expect(lines({ titan })).toEqual([])
  },
)

test(
  'a lent agent takes over after the running turn and Titan goes back at the time, also across a restart',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const {
      titan,
      session,
      lend,
    } = await allowed()
    await titan.startTask({ key: 'reports' })
    await settled({ session })
    const running = app.claude.plan({
      titan: titan.id,
      text: 'Move yourself now',
      hold: true,
    })
    onTestFinished(() => running.release())
    await titan.chat({ text: 'Move yourself now' })

    expect(await lend()).toMatchObject({
      agent: {
        harness: 'codex',
        account: 'codex:test',
      },
      until: LENT_UNTIL,
      earlier: {
        harness: 'claude',
        account: 'claude:test',
      },
    })
    expect(lines({ titan })).toEqual([expect.stringMatching(/codex:test.*until 2026-12-24T14:00Z.*use the other account up to 2pm/)])
    const saved = readEvents({
      titanId: titan.id,
      types: ['titan.configured'],
    }).at(-1)!
    expect(saved).toMatchObject({
      actor: 'titan',
      data: {
        titan: {
          agent: { account: 'codex:test' },
          loan: { ask: { text: WORDS } },
        },
      },
    })

    await titan.owner({
      args: [
        'send',
        '--text',
        'Sent during the turn',
      ],
    })
    expect(session.closed).toBe(false)
    expect(heardOn({
      titan,
      harness: 'codex',
      text: 'Sent during the turn',
    })).toEqual([])
    running.release()
    await until({
      what: 'the waiting message to reach the lent agent',
      check: () => heardOn({
        titan,
        harness: 'codex',
        text: 'Sent during the turn',
      }).length === 1,
    })
    expect(heardOn({
      titan,
      harness: 'claude',
      text: 'Sent during the turn',
    })).toEqual([])

    await restartAt({
      titan,
      clock,
      at: AFTER,
    })
    await until({
      what: 'Titan to go back to its own agent',
      check: () => lines({ titan }).some(line => /^Titan goes back to claude:test/.test(line)),
    })
    expect(await agentNow({ titan })).not.toHaveProperty('until')

    await workerLine({
      titan,
      key: 'reports',
      line: 'done: The export is written',
    })
    await until({
      what: 'the report to wake Titan on its own agent',
      check: () => heardOn({
        titan,
        harness: 'claude',
        text: 'The export is written',
      }).length > 0,
    })
    expect(heardOn({
      titan,
      harness: 'codex',
      text: 'The export is written',
    })).toEqual([])
  },
)

test(
  'a loan ends at its time while Othrys keeps running',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const {
      titan,
      session,
      lend,
    } = await allowed()
    await lend()
    await settled({ session })
    await until({
      what: 'the lent agent in use',
      check: async () => (await agentNow({ titan })).until === LENT_UNTIL,
    })
    await until({
      what: 'a wake-up set for the end of the loan',
      check: () => [...timers].some(({ at }) => at === Date.parse(LENT_UNTIL)),
    })
    now = Date.parse(LENT_UNTIL)
    clock.set({ at: LENT_UNTIL })

    for (const timer of [...timers].filter(({ at }) => at <= now)) {
      timers.delete(timer)
      timer.fire()
    }

    await until({
      what: 'Titan back on its own agent',
      check: () => lines({ titan }).some(line => /^Titan goes back to claude:test/.test(line)),
    })
    expect(await agentNow({ titan })).not.toHaveProperty('until')
  },
)

test(
  'Titan stays on the lent agent while its earlier account refuses work, says so once and goes back afterwards',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const {
      titan,
      lend,
    } = await allowed()
    await lend()
    const refusal = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Uses up the account'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-24T15:00:00Z') / 1000,
      },
    })
    onTestFinished(() => refusal.stop())
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'uses-it-up',
        '--title',
        'Uses up the account',
        '--brief',
        'Uses up the account',
        '--harness',
        'claude',
        '--account',
        'claude:test',
      ],
    })
    await until({
      what: 'the earlier account to refuse work',
      check: () => loadTitan({ titanId: titan.id }).state.accountWaits?.['claude:test'],
    })
    await titan.owner({
      args: [
        'outcome',
        'uses-it-up',
        'cancelled',
      ],
    })

    const stays = () => lines({ titan }).filter(line => line.startsWith('Titan stays on codex:test'))
    await restartAt({
      titan,
      clock,
      at: AFTER,
    })
    await until({
      what: 'the line that Titan stays',
      check: () => stays().length > 0,
    })
    await restartAt({
      titan,
      clock,
      at: '2026-12-24T14:30:00Z',
    })
    expect((await agentNow({ titan })).agent.account).toBe('codex:test')

    await restartAt({
      titan,
      clock,
      at: '2026-12-24T15:01:00Z',
    })
    await until({
      what: 'Titan to go back once the account takes work',
      check: () => lines({ titan }).some(line => line.startsWith('Titan goes back to claude:test')),
    })
    expect(stays()).toHaveLength(1)
    expect((await agentNow({ titan })).agent.account).toBe('claude:test')
  },
)

test(
  'an agent the owner picks on the page ends the loan and stays past its time',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const {
      titan,
      lend,
    } = await allowed()
    await lend()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [
        JSON.stringify({
          harness: 'codex',
          account: 'codex:test',
          model: 'gpt-6-luna',
        }),
      ],
    })
    page.close()
    await restartAt({
      titan,
      clock,
      at: AFTER,
    })
    const now = await agentNow({ titan })
    expect(now.agent).toMatchObject({
      account: 'codex:test',
      model: 'gpt-6-luna',
    })
    expect(now).not.toHaveProperty('until')
    expect(lines({ titan })).toHaveLength(1)
  },
)

test(
  'Titan returns to its own agent at once with --back',
  async () => {
    const {
      titan,
      session,
      quote,
    } = await allowed()
    const asTitan = titan.as({ session })
    await asTitan.run({
      args: [
        'titan',
        'agent',
        '--model',
        'sonnet',
        ...quote,
      ],
    })
    expect((await agentNow({ titan })).agent).toMatchObject({
      account: 'claude:test',
      model: 'sonnet',
    })
    const goBack = async () => (await agentCli({
      titan,
      session,
      args: [
        'titan',
        'agent',
        '--back',
        '--event-id',
        'back-once',
      ],
    })).output
    const back = await goBack()
    expect(back.agent.account).toBe('claude:test')
    expect(back.agent.model).not.toBe('sonnet')
    expect(await goBack()).toEqual(back)
    expect(await asTitan.refused({
      args: [
        'titan',
        'agent',
        '--back',
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
  },
)
