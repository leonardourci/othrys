// Runs for: apps/server/accounts, apps/server/agents, apps/server/messages, apps/server/titan, apps/server/workers
// Holds: which account a start takes among those its Titan allows, on answers of the real quota-axi in `setup/fixtures/quota-axi/`: the short window and the week, starts at the same moment, the only account of another Titan, and an old or missing reading. `answerQuota` in `setup/quota.ts` gives a login one of those answers, moved to the present of the test's clock.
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
let office: Titan
let accounts = 0

beforeAll(async () => {
  othrys = await startOthrys()
})

beforeEach(async () => {
  titan = await othrys.titan()
  office = await othrys.titan()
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

function shareAccounts({
  personal,
  work,
}: {
  personal: Login[]
  work?: Login
}): void {
  editSettings({
    change: ({ document }) => {
      document.titans[titan.id]!.accounts = personal.map(({ name }) => name)
      Object.assign(
        document.titans[office.id]!,
        {
          name: 'Hades',
          accounts: work ? [work.name] : [],
        },
      )
    },
  })
}

async function startAtWork({
  key,
  by = titan,
}: {
  key: string
  by?: Titan
}): Promise<{
  task: string
  account: string
  why: string
}> {
  const folder = titan.folder({ name: `${by.id}/${key}` })
  const turn = othrys.claude.plan({
    titan: by.id,
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
  })
  onTestFinished(turn.release)
  const { card } = await by.owner({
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
  const receipt = await by.owner({
    args: [
      'task',
      'start',
      key,
      '--level',
      'medium',
    ],
  })
  const agent = await by.agent({ cwd: folder })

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
  'an account without a five-hour window counts by its week, and the only account of another Titan keeps its short window for that Titan',
  async () => {
    const weekOnly = login({ answer: 'week-only' })
    const workOnly = login({ answer: 'five-hours-going' })
    shareAccounts({
      personal: [
        workOnly,
        weekOnly,
      ],
      work: workOnly,
    })

    const personal = await startAtWork({ key: 'personal-task' })
    expect(personal.account).toBe(weekOnly.folder)
    expect(personal.why).toContain(`on ${weekOnly.name}: 98% of the week left, no agents there`)
    expect(personal.why).toContain(`${workOnly.name}: 46% of the 5 hours left, no agents there, keeps room for Titan Hades`)

    const own = await startAtWork({
      key: 'work-task',
      by: office,
    })
    expect(own.account).toBe(workOnly.folder)
    expect(taskStateText({ task: own.task })).not.toContain('warnings:')
  },
)

test(
  'a Titan without a list of accounts, which may use every one, also leaves room for the Titan that has only one',
  async () => {
    login({ answer: 'week-only' })
    const workOnly = login({ answer: 'five-hours-going' })
    shareAccounts({
      personal: [],
      work: workOnly,
    })
    editSettings({
      change: ({ document }) => {
        delete document.titans[titan.id]!.accounts
      },
    })

    const personal = await startAtWork({ key: 'any-account' })
    expect(personal.account).not.toBe(workOnly.folder)
    expect(personal.why).toContain(`${workOnly.name}: 46% of the 5 hours left, no agents there, keeps room for Titan Hades`)
  },
)

test(
  'starts at the same moment share the accounts by what is left for each agent',
  async () => {
    const most = login({ answer: 'week-only' })
    const less = login({ answer: 'even' })
    shareAccounts({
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
  'what another Titan cannot use before the reset goes to a few visitors first',
  async () => {
    const own = login({ answer: 'week-only' })
    const workOnly = login({ answer: 'ends-soon' })
    shareAccounts({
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
  'work starts on an account kept for another Titan when nothing else has quota, and the card says so',
  async () => {
    const spent = login({ answer: 'spent' })
    const workOnly = login({ answer: 'five-hours-going' })
    shareAccounts({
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
        .includes(`warnings: ${workOnly.name} keeps room for Titan Hades; started anyway`),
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
    shareAccounts({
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

    shareAccounts({ personal: [neverRead] })
    expect((await startAtWork({ key: 'never-read' })).account).toBe(neverRead.folder)
  },
)

test(
  'a Titan that has not run yet lists its accounts by what is left',
  async () => {
    const less = login({ answer: 'even' })
    const most = login({ answer: 'week-only' })
    shareAccounts({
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
    expect(listed.limit.accounts).toEqual([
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

test(
  'a task started from its card without an account takes the one with the most room, not the one Titan runs on',
  async () => {
    const busy = login({ answer: 'five-hours-going' })
    const free = login({ answer: 'week-only' })
    shareAccounts({ personal: [busy] })
    expect((await titan.chat({ text: 'Begin on the busy one' })).env.CLAUDE_CONFIG_DIR).toBe(busy.folder)
    shareAccounts({
      personal: [
        busy,
        free,
      ],
    })
    const folder = titan.folder({ name: 'from-its-card' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'From its card',
        '--key',
        'from-its-card',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'from-its-card',
        '--harness',
        'claude',
        '--model',
        'sonnet',
        '--text',
        'Begin here',
      ],
    })
    expect((await titan.agent({ cwd: folder })).env.CLAUDE_CONFIG_DIR).toBe(free.folder)
  },
)
