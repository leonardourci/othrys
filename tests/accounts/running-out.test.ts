// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/workers
// Holds: the one word that wakes Titan before an account is empty, with its tasks there and the accounts with room, the warning of a start when more agents are on an account than fit until its reset, the try that a reading with new room starts on an account that is out, and when an account at work is read again.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { checkAccountsAtWork } from '#accounts/running-out.ts'
import { quietTryDue } from '#accounts/account-waits.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { answerQuota, refuseTries, type QuotaAnswer } from '../setup/quota.ts'
import { editSettings } from '../setup/settings-file.ts'

const START = '2026-01-05T10:00:00Z'
const HALF_AN_HOUR_LATER = '2026-01-05T10:30:00Z'
const FIVE_HOURS_USED_UP = {
  status: 'rejected',
  rateLimitType: 'five_hour',
  resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
} as const

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys({ accountCheckMs: 100 })
})

function login({
  name,
  answer,
}: {
  name: string
  answer: QuotaAnswer
}): string {
  const folder = join(
    process.env.TMPDIR!,
    'othrys-run',
    name,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  answerQuota({
    login: folder,
    answer,
  })
  editSettings({
    change: ({ document }) => {
      document.accounts[`claude:${name}`] = {
        provider: 'claude',
        folder,
      }
    },
  })

  return folder
}

const reads = ({ folder }: { folder: string }) => readFileSync(
  join(
    folder,
    'quota-reads',
  ),
  'utf8',
).trimEnd()
  .split('\n')

const useAccounts = ({
  titan,
  accounts,
}: {
  titan: Titan
  accounts: string[]
}) => editSettings({
  change: ({ document }) => {
    document.titans[titan.id]!.accounts = accounts
  },
})

async function startAtWork({
  titan,
  key,
  account,
  refused = false,
}: {
  titan: Titan
  key: string
  account: string
  refused?: boolean
}): Promise<string> {
  const turn = othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
    ...(refused ? { quota: FIVE_HOURS_USED_UP } : {}),
  })
  onTestFinished(turn.release)
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--title',
      key,
      '--key',
      key,
      '--brief',
      `Brief for ${key}`,
      '--folder',
      titan.folder({ name: `personal/${key}` }),
      '--level',
      'medium',
      '--account',
      account,
    ],
  })

  return card.id as string
}

test(
  'before an account is empty Titan is woken once, and the command it reads moves a task that is at work to an account with room',
  async () => {
    const titan = await othrys.titan()
    login({
      name: 'going',
      answer: 'five-hours-going',
    })
    const roomy = login({
      name: 'roomy',
      answer: 'week-only',
    })
    useAccounts({
      titan,
      accounts: [
        'claude:roomy',
        'claude:going',
      ],
    })
    const session = await titan.chat({ text: 'Good morning' })
    const task = await startAtWork({
      titan,
      key: 'long-job',
      account: 'claude:going',
    })
    const told = () => session.received.filter(text => text.includes('claude:going runs out of the 5 hours'))
    await until({
      what: 'Titan to hear that the account runs out',
      check: () => told().length > 0,
    })
    expect(told()[0]).toContain(task)
    expect(told()[0]).toMatch(/Room elsewhere: claude:roomy \(98% of the week left, .*\)/)

    await titan.owner({
      args: [
        'usage',
        '--refresh',
      ],
    })
    const saved = loadTitan({ titanId: titan.id }).state.titanMessages ?? []
    expect(saved.filter(({ text }) => text.includes('claude:going runs out of'))).toHaveLength(1)

    const command = /`othrys (send --task [^`]+) --text "([^`"]+)"`/.exec(told()[0]!)!
    const folder = titan.folder({ name: 'personal/long-job' })
    const before = othrys.claude.sessions.filter(({ cwd }) => cwd === folder)
    expect(before).toHaveLength(1)
    expect(
      before[0]!.answered,
      'the task must still be in its first turn',
    ).toBe(0)
    await titan.as({ session }).run({
      args: [
        ...command[1]!.split(' '),
        '--text',
        command[2]!,
      ],
    })
    const moved = await until({
      what: 'the task to go on at the other account',
      check: () => othrys.claude.sessions.find(({
        cwd,
        env,
        received,
      }) => cwd === folder && env.CLAUDE_CONFIG_DIR === roomy && received.length > 0),
    })
    expect(moved.received[0]).toContain(command[2]!)
    expect(before[0]!.closed).toBe(true)
    expect(loadTitan({ titanId: titan.id }).state.cards[task]?.agent?.account).toBe('claude:roomy')
  },
)

test(
  'an account that stops after Titan heard that it runs out is announced once, also when Titan is done with that line',
  async () => {
    const titan = await othrys.titan()
    login({
      name: 'stopping',
      answer: 'five-hours-going',
    })
    login({
      name: 'titans-own',
      answer: 'week-only',
    })
    useAccounts({
      titan,
      accounts: [
        'claude:titans-own',
        'claude:stopping',
      ],
    })
    const session = await titan.chat({ text: 'Good morning' })
    await startAtWork({
      titan,
      key: 'goes-on',
      account: 'claude:stopping',
    })
    await until({
      what: 'Titan to hear that the account runs out',
      check: () => session.received.some(text => text.includes('claude:stopping runs out of the 5 hours')),
    })
    await startAtWork({
      titan,
      key: 'cut-off',
      account: 'claude:stopping',
      refused: true,
    })
    await until({
      what: 'Titan to hear that the account stopped',
      check: () => session.received.some(text => text.includes('claude:stopping refused the last try')) && session.answered === session.received.length,
    })
    const stops = () => readEvents({
      titanId: titan.id,
      types: ['titan.message'],
    }).filter(event => event.type === 'titan.message' && event.data.text.startsWith('claude:stopping refused the last try'))
    await titan.as({ session }).run({
      args: [
        'titan',
        'processed',
        stops()[0]!.id,
      ],
    })
    await titan.chat({ text: 'Anything new?' })
    await until({
      what: 'Titan to answer after it was done with the line',
      check: () => session.received.some(text => text.includes('Anything new?')) && session.answered === session.received.length,
    })
    expect(stops()).toHaveLength(1)
  },
)

test(
  'an account that is out recovers on each newer reading with room, without retrying the same reading',
  async () => {
    const clock = useFakeClock({
      now: START,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const folder = login({
      name: 'out',
      answer: 'spent',
    })
    login({
      name: 'titans-own',
      answer: 'week-only',
    })
    useAccounts({
      titan,
      accounts: [
        'claude:titans-own',
        'claude:out',
      ],
    })
    await titan.chat({ text: 'Good morning' })
    await startAtWork({
      titan,
      key: 'stopped',
      account: 'claude:out',
      refused: true,
    })
    const sessions = () => othrys.claude.sessions.filter(({ cwd }) => cwd === titan.folder({ name: 'personal/stopped' }))
    const allStopped = () => sessions().length > 0 && sessions().every(({ closed }) => closed)
    await until({
      what: 'the account to refuse the task',
      check: allStopped,
    })
    const tries = refuseTries({
      claude: othrys.claude,
      titanId: titan.id,
    })

    const readAt = async ({
      time,
      answer,
    }: {
      time: string
      answer: QuotaAnswer
    }) => {
      const before = reads({ folder }).length
      const at = `2026-01-05T${time}:00Z`
      answerQuota({
        login: folder,
        answer,
        at,
      })
      clock.set({ at })
      await until({
        what: `the account to be read at ${time}`,
        check: () => reads({ folder }).length > before,
      })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          `Looked at ${time}`,
        ],
      })
    }

    await readAt({
      time: '10:05',
      answer: 'spent',
    })
    await until({
      what: 'the first regular try to be refused',
      check: () => tries.times.length === 1 && allStopped(),
    })
    await readAt({
      time: '10:10',
      answer: 'week-only',
    })
    await until({
      what: 'the try after the reading with room to be refused',
      check: () => tries.times.length === 2 && allStopped(),
    })

    for (const {
      time,
      count,
    } of [
        {
          time: '10:15',
          count: 3,
        },
        {
          time: '10:20',
          count: 4,
        },
      ]) {
      await readAt({
        time,
        answer: 'week-only',
      })
      await until({
        what: 'the new reading to release one try',
        check: () => tries.times.length === count && allStopped(),
      })
    }

    expect(
      quietTryDue({ account: 'claude:out' }),
      'a try because of a reading that still shows room',
    ).toBe(false)
    await readAt({
      time: '10:25',
      answer: 'week-only',
    })
    await until({
      what: 'the next regular try',
      check: () => tries.times.length === 5,
    })
    expect(tries.times).toEqual([
      '10:05',
      '10:10',
      '10:15',
      '10:20',
      '10:25',
    ])
  },
)

test(
  'an account whose reading takes ten seconds is read again five minutes after that reading began, without quota-axi\'s last answer',
  async () => {
    const clock = useFakeClock({
      now: START,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const folder = login({
      name: 'slow',
      answer: 'week-only',
    })
    useAccounts({
      titan,
      accounts: ['claude:slow'],
    })
    await startAtWork({
      titan,
      key: 'slow-reading',
      account: 'claude:slow',
    })
    const readAt = ({ at }: { at: string }) => othrys.home().accounts.list
      .find(({ name }) => name === 'claude:slow')?.readAt === at
    await until({
      what: 'the first reading',
      check: () => readAt({ at: '2026-01-05T10:00:00.000Z' }),
    })

    const hold = join(
      folder,
      'hold',
    )
    const release = () => rmSync(
      hold,
      { force: true },
    )
    writeFileSync(
      hold,
      '',
    )
    onTestFinished(release)
    clock.set({ at: '2026-01-05T10:05:00Z' })
    await until({
      what: 'the second reading to begin',
      check: () => existsSync(join(
        folder,
        'held',
      )),
    })
    clock.set({ at: '2026-01-05T10:05:10Z' })
    release()
    await until({
      what: 'the second reading to end',
      check: () => readAt({ at: '2026-01-05T10:05:00.000Z' }),
    })

    const before = reads({ folder }).length
    clock.set({ at: '2026-01-05T10:10:00Z' })
    await until({
      what: 'the account to be read at 10:10',
      check: () => reads({ folder }).length > before,
    })
    expect(
      Number(/--max-age (\d+)m/.exec(reads({ folder }).at(-1)!)?.[1]),
      'the minutes in which quota-axi may answer with its last answer, now 4 minutes 50 seconds old',
    ).toBeLessThanOrEqual(4)
  },
)

test(
  'a start says when more agents are on an account than fit until its reset, and starts anyway',
  async () => {
    const clock = useFakeClock({
      now: START,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const folder = login({
      name: 'crowded',
      answer: 'one-hour-in',
    })
    useAccounts({
      titan,
      accounts: ['claude:crowded'],
    })

    for (const key of [
      'one',
      'two',
      'three',
      'four',
    ]) {
      await startAtWork({
        titan,
        key,
        account: 'claude:crowded',
      })
    }

    answerQuota({
      login: folder,
      answer: 'half-an-hour-later',
      at: HALF_AN_HOUR_LATER,
    })
    clock.set({ at: HALF_AN_HOUR_LATER })
    const preview = await until({
      what: 'the use of one agent to be known',
      check: async () => {
        const { warnings } = await titan.owner({
          args: [
            'dispatch',
            '--level',
            'medium',
          ],
        })

        return (warnings as string[] | undefined)?.[0]
      },
    })
    expect(preview).toMatch(/^about 3 agents fit into what is left of the 5 hours of claude:crowded until the reset at .+; this start makes 5$/)

    const task = await startAtWork({
      titan,
      key: 'five',
      account: 'claude:crowded',
    })
    expect(othrys.claude.sessions.filter(({ cwd }) => cwd.endsWith('/five'))).toHaveLength(1)
    expect(loadTitan({ titanId: titan.id }).state.cards[task]?.launch?.record?.warnings?.[0]).toContain('this start makes 5')
  },
)

test.each([
  { untilReset: undefined },
  { untilReset: '2026-01-05T11:00:00Z' },
])(
  'an unused account returns to level picks after a fresh reading, with reset $untilReset',
  async ({ untilReset }) => {
    const clock = useFakeClock({
      now: START,
      dateOnly: true,
    })
    const titan = await othrys.titan()
    const name = untilReset ? 'reset-idle' : 'unknown-idle'
    const account = `claude:${name}`
    const folder = login({
      name,
      answer: 'week-only',
    })
    const backup = `claude:${name}-backup`
    login({
      name: `${name}-backup`,
      answer: 'even',
    })
    useAccounts({
      titan,
      accounts: [
        account,
        backup,
      ],
    })
    const marks = join(
      process.env.OTHRYS_HOME!,
      'accounts.json',
    )
    await othrys.restart({
      whileStopped: async () => {
        writeFileSync(
          marks,
          JSON.stringify({
            [account]: {
              seenAt: START,
              limit: 'session',
              ...(untilReset ? { until: untilReset } : {}),
            },
          }),
        )
      },
    })
    await checkAccountsAtWork()
    expect(JSON.parse(readFileSync(
      marks,
      'utf8',
    ))[account]).toBeDefined()
    await checkAccountsAtWork()
    expect(JSON.parse(readFileSync(
      marks,
      'utf8',
    ))[account]).toBeDefined()
    answerQuota({
      login: folder,
      answer: 'week-only',
      at: HALF_AN_HOUR_LATER,
    })
    clock.set({ at: HALF_AN_HOUR_LATER })
    await until({
      what: 'the fresh quota reading to release the saved refusal without waiting work',
      check: () => !JSON.parse(readFileSync(
        marks,
        'utf8',
      ))[account],
    })
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        name,
        '--key',
        name,
        '--brief',
        'Use the recovered account',
        '--folder',
        titan.folder({ name }),
        '--level',
        'medium',
      ],
    })
    const started = loadTitan({ titanId: titan.id }).state.cards[card.id as string]
    expect(started?.agent?.account).toBe(account)
  },
)
