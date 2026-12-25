// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/poleis, apps/server/workers
// Holds: which account a start takes among those its polis allows, on answers of the real quota-axi in `setup/fixtures/quota-axi/`: the short window and the week, starts at the same moment, the only account of another polis, and an old or missing reading. `answerQuota` in `setup/quota.ts` gives a login one of those answers, moved to the present of the test's clock.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { tightestRoom } from '#accounts/account-room.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { answerQuota, type QuotaAnswer } from '../setup/quota.ts'
import { editSettings } from '../setup/settings-file.ts'
import { taskStateText } from '../setup/task-folder.ts'

let othrys: Othrys
let titan: Titan
let accounts = 0

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(async () => {
  titan = await othrys.titan()
})

interface Login {
  name: string
  folder: string
}

function login({ answer }: { answer?: QuotaAnswer } = {}): Login {
  accounts += 1
  const name = `claude:room-${accounts}`
  const folder = join(
    process.env.TMPDIR!,
    'othrys-run',
    `claude-room-${accounts}`,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )

  if (answer) {
    answerQuota({
      login: folder,
      answer,
    })
  }

  editSettings({
    change: ({ document }) => {
      document.accounts[name] = {
        provider: 'claude',
        folder,
      }
    },
  })

  return {
    name,
    folder,
  }
}

function usePoleis({
  personal,
  work,
}: {
  personal: Login[]
  work?: Login
}): void {
  editSettings({
    change: ({ document }) => {
      document.poleis = {
        personal: {
          folders: [titan.folder({ name: 'personal' })],
          accounts: personal.map(({ name }) => name),
        },
        ...work ? {
          work: {
            folders: [titan.folder({ name: 'work' })],
            accounts: [work.name],
          },
        } : {},
      }
      document.titans[titan.id]!.polis = 'personal'
    },
  })
}

async function startAtWork({
  key,
  polis = 'personal',
}: {
  key: string
  polis?: 'personal' | 'work'
}): Promise<{
  task: string
  account: string
  why: string
}> {
  const folder = titan.folder({ name: `${polis}/${key}` })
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
      '--no-start',
      '--title',
      key,
      '--key',
      key,
      '--brief',
      `Brief for ${key}`,
      '--folder',
      folder,
    ],
  })
  const receipt = await titan.owner({
    args: [
      'task',
      'start',
      key,
      '--level',
      'medium',
    ],
  })
  const agent = await titan.agent({ cwd: folder })

  return {
    task: card.id as string,
    account: agent.env.CLAUDE_CONFIG_DIR!,
    why: String(receipt.why),
  }
}

async function startOneByOne({ keys }: { keys: string[] }): Promise<string[]> {
  const used: string[] = []

  for (const key of keys) {
    used.push((await startAtWork({ key })).account)
  }

  return used
}

const unreadable = ({ folder }: Login) => writeFileSync(
  join(
    folder,
    'unreadable',
  ),
  '',
)

test(
  'an account without a five-hour window counts by its week, and the only account of another polis keeps its short window for that polis',
  async () => {
    const weekOnly = login({ answer: 'week-only' })
    const workOnly = login({ answer: 'five-hours-going' })
    usePoleis({
      personal: [
        workOnly,
        weekOnly,
      ],
      work: workOnly,
    })

    const personal = await startAtWork({ key: 'personal-task' })
    expect(personal.account).toBe(weekOnly.folder)
    expect(personal.why).toContain(`on ${weekOnly.name}: 98% of the week left, no agents there`)
    expect(personal.why).toContain(`${workOnly.name}: 46% of the 5 hours left, no agents there, keeps room for polis work`)

    const own = await startAtWork({
      key: 'work-task',
      polis: 'work',
    })
    expect(own.account).toBe(workOnly.folder)
    expect(taskStateText({ task: own.task })).not.toContain('warnings:')
  },
)

test(
  'starts at the same moment share the accounts by what is left for each agent',
  async () => {
    const most = login({ answer: 'week-only' })
    const less = login({ answer: 'even' })
    usePoleis({
      personal: [
        less,
        most,
      ],
    })

    const started = await Promise.all([
      'one',
      'two',
      'three',
      'four',
      'five',
    ].map(key => startAtWork({ key })))
    const used = started.map(({ account }) => account)
    expect(used.filter(account => account === most.folder)).toHaveLength(3)
    expect(used.filter(account => account === less.folder)).toHaveLength(2)
  },
)

test(
  'what another polis cannot use before the reset goes to a few visitors first',
  async () => {
    const own = login({ answer: 'week-only' })
    const workOnly = login({ answer: 'ends-soon' })
    usePoleis({
      personal: [
        own,
        workOnly,
      ],
      work: workOnly,
    })

    expect(await startOneByOne({
      keys: [
        'first',
        'second',
        'third',
        'fourth',
      ],
    })).toEqual([
      workOnly.folder,
      own.folder,
      workOnly.folder,
      own.folder,
    ])
  },
)

test(
  'work starts on an account kept for another polis when nothing else has quota, and the card says so',
  async () => {
    const spent = login({ answer: 'spent' })
    const workOnly = login({ answer: 'five-hours-going' })
    usePoleis({
      personal: [
        spent,
        workOnly,
      ],
      work: workOnly,
    })

    const started = await startAtWork({ key: 'last-resort' })
    expect(started.account).toBe(workOnly.folder)
    await until({
      what: 'the card to say whose account it took',
      check: () => taskStateText({ task: started.task })
        .includes(`warnings: ${workOnly.name} keeps room for polis work; started anyway`),
    })
  },
)

test(
  'an account that cannot be read counts by its last good reading, which the receipt says, and one never read goes last',
  async () => {
    const most = login({ answer: 'week-only' })
    const less = login({ answer: 'even' })
    const neverRead = login()
    unreadable(neverRead)
    usePoleis({
      personal: [
        neverRead,
        less,
        most,
      ],
    })
    expect((await startAtWork({ key: 'readable' })).account).toBe(most.folder)

    unreadable(most)
    unreadable(less)
    const next = await startAtWork({ key: 'not-readable' })
    expect(next.account).toBe(less.folder)
    expect(next.why).toContain(`on ${less.name}: 50% of the week left, last good reading 0m old, no agents there`)
    expect(next.why).toContain(`${most.name}: 98% of the week left, last good reading 0m old, 1 agent there`)
    expect(next.why).toContain(`${neverRead.name}: quota unknown`)

    usePoleis({ personal: [neverRead] })
    expect((await startAtWork({ key: 'never-read' })).account).toBe(neverRead.folder)
  },
)

test(
  'a Titan that has not run yet lists its accounts by what is left',
  async () => {
    const less = login({ answer: 'even' })
    const most = login({ answer: 'week-only' })
    usePoleis({
      personal: [
        less,
        most,
      ],
    })
    await startAtWork({ key: 'reads-both' })

    const listed = await titan.owner({
      args: [
        'rule',
        'list',
      ],
    })
    expect(listed.polis.accounts).toEqual([
      most.name,
      less.name,
    ])
  },
)

test(
  'an old reading counts a window that has reset since then as full',
  () => {
    const room = tightestRoom({
      scopes: [
        {
          status: 'known',
          boundedBy: [
            'five_hour',
            'seven_day',
          ],
        },
      ],
      windows: [
        {
          id: 'five_hour',
          label: 'session',
          used: 100,
          resetsAt: '2026-01-01T00:00:00Z',
          timeLeft: 20,
        },
        {
          id: 'seven_day',
          label: 'week',
          used: 70,
          resetsAt: '2099-01-01T00:00:00Z',
          timeLeft: 60,
        },
      ],
    })

    expect(room).toEqual({
      window: 'week',
      left: 30,
      pace: 0.5,
    })
  },
)
