import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { useFakeClock } from './setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { answerQuota, type QuotaAnswer } from './setup/quota.ts'
import { editSettings } from './setup/settings-file.ts'

const START = '2026-01-05T10:00:00Z'
const HALF_AN_HOUR_LATER = '2026-01-05T10:30:00Z'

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

const usePolis = ({
  titan,
  accounts,
}: {
  titan: Titan
  accounts: string[]
}) => editSettings({
  change: ({ document }) => {
    document.poleis = {
      personal: {
        folders: [titan.folder({ name: 'personal' })],
        accounts,
      },
    }
    document.titans[titan.id]!.polis = 'personal'
  },
})

async function startAtWork({
  titan,
  key,
  account,
}: {
  titan: Titan
  key: string
  account: string
}): Promise<string> {
  const turn = othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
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
    usePolis({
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

    const command = /`othrys (task send [^`]+) --text "([^`"]+)"`/.exec(told()[0]!)!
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
    usePolis({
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
