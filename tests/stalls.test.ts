import { withWriter } from '#core/writer.ts'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { workerLine, prepareWorkerLogFile } from './setup/worker-log.ts'
import { loadTitan } from '#core/store.ts'
import { readEvents } from '#core/event-log.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { readyForReview, type Link } from '#tasks/delivery/model.ts'
import { createStallChecks, heartbeatInterval } from '#titan/stalls.ts'
import { pullRequestStatus } from '#integrations/github/pull-request.ts'
import { createProject } from './setup/projects.ts'
import { git } from './setup/upgrade.ts'
import { taskFolder } from './setup/task-folder.ts'

const MINUTE = 60_000
const FOUR_HOURS = 4 * 60 * MINUTE
const STALL_MS = 1000

let othrys: Othrys
let stallClockOffsetMs = 0
let stallPolls = 0
let github: string

beforeAll(async () => {
  github = mkdtempSync(join(
    tmpdir(),
    'othrys-stall-github-',
  ))
  mkdirSync(
    join(
      github,
      'o',
      'shop',
    ),
    { recursive: true },
  )
  process.env.OTHRYS_FAKE_GITHUB = github
  process.env.OTHRYS_GH_AXI = join(
    import.meta.dirname,
    'setup',
    'fixtures',
    'gh-axi.mjs',
  )
  othrys = await startOthrys({
    stallDelay: STALL_MS,
    stallNow: () => {
      stallPolls++

      return Date.now() + stallClockOffsetMs
    },
  })
})

const observeStallPolls = async () => {
  const started = stallPolls
  await until({
    what: 'the stall clock to advance through two polls',
    check: () => stallPolls >= started + 2,
  })
}

const mentions = ({
  received,
  text,
}: {
  received: string[]
  text: string
}) => received.filter(message => message.includes(text)).length

const watchedTitan = async () => {
  stallClockOffsetMs = 0
  const titan = await othrys.titan()
  // Later tests advance the same stall clock and would wake this Titan again.
  onTestFinished(async () => {
    await titan.owner({
      args: [
        'titan',
        'remove',
        titan.id,
      ],
    })
  })
  await titan.owner({
    args: [
      'settings',
      'set',
      '--json',
      '{"reviewMinutes":1}',
    ],
  })
  const main = await titan.chat({ text: 'Watch the workers.' })
  await until({
    what: 'the first turn to finish',
    check: () => main.answered === 1,
  })

  return {
    titan,
    main,
  }
}

const stoppedLine = ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => async () => {
  const { id } = await titan.task({ key })

  return `(othrys-task:${id}) stopped: the worker stopped without writing to its worker.log`
}

test(
  'a worker that stops without a final line wakes Titan once, again at each recheck while unchanged, and no more once it reports done',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'silent' })
    const stopped = await stoppedLine({
      titan,
      key: 'silent',
    })()

    await until({
      what: 'Titan to hear that the worker stopped',
      check: () => mentions({
        received: main.received,
        text: stopped,
      }) === 1,
    })
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: stopped,
    })).toBe(1)
    expect(worker.stopReminders).toHaveLength(1)

    stallClockOffsetMs += 10 * MINUTE
    await until({
      what: 'the recheck ten minutes later',
      check: () => main.received.some(message => message.includes(`${stopped} (alarm 2)`)),
    })

    await workerLine({
      titan,
      key: 'silent',
      line: 'done: Export written',
    })
    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('declared: done: Export written')),
    })
    stallClockOffsetMs += 2 * MINUTE
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: stopped,
    })).toBe(2)
  },
)

test(
  'every card in a batched alarm has a durable record and retains its cadence after restarts',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const first = await titan.startTask({ key: 'batch-a' })
    const second = await titan.startTask({ key: 'batch-b' })
    const waiting = await titan.startTask({ key: 'batch-wait' })
    const a = await titan.task({ key: 'batch-a' })
    const b = await titan.task({ key: 'batch-b' })
    const wait = await titan.task({ key: 'batch-wait' })
    await until({
      what: 'all batch workers to stop',
      check: () => first.worker.answered === 1
        && second.worker.answered === 1 && waiting.worker.answered === 1,
    })
    await workerLine({
      titan,
      key: wait.id,
      line: 'waiting: Background job until 0',
    })
    const alarms = () => readEvents({
      titanId: titan.id,
      types: ['task.worker-alarm'],
    }).filter(event => event.type === 'task.worker-alarm')
    const firstCounts = () => alarms().filter(event => event.cardId === a.id)
      .map(event => event.data.count)
    const secondCounts = () => alarms().filter(event => event.cardId === b.id)
      .map(event => event.data.count)
    const waitCounts = () => alarms().filter(event => event.cardId === wait.id)
      .map(event => event.data.count)
    stallClockOffsetMs = 2 * STALL_MS
    await until({
      what: 'one durable alarm per batched card',
      check: () => alarms().length === 3,
    })
    expect(main.received.some(text => text.includes(`othrys-task:${a.id}`) && text.includes(`othrys-task:${b.id}`) && text.includes(`othrys-task:${wait.id}`))).toBe(true)
    expect(main.received.filter(text => text.includes(`(othrys-task:${a.id}) stopped:`))).toHaveLength(1)
    expect(main.received.filter(text => text.includes(`(othrys-task:${b.id}) stopped:`))).toHaveLength(1)
    expect(main.received.filter(text => text.includes(`(othrys-task:${wait.id}) wait recheck:`))).toHaveLength(1)
    expect(alarms()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        cardId: a.id,
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        data: {
          kind: 'stopped',
          count: 1,
          reset: '',
          alarm: expect.any(String),
          detail: 'the worker stopped without writing to its worker.log',
        },
      }),
      expect.objectContaining({
        cardId: b.id,
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        data: {
          kind: 'stopped',
          count: 1,
          reset: '',
          alarm: expect.any(String),
          detail: 'the worker stopped without writing to its worker.log',
        },
      }),
      expect.objectContaining({
        cardId: wait.id,
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        data: {
          kind: 'wait-lapsed',
          count: 1,
          alarm: expect.any(String),
          detail: expect.stringContaining('waiting: Background job until 0'),
        },
      }),
    ]))
    await titan.owner({
      args: [
        'task',
        'hold',
        wait.id,
        '--reason',
        'Discuss the background job',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'release',
        wait.id,
      ],
    })
    await othrys.restart()
    stallClockOffsetMs += 9 * MINUTE
    await observeStallPolls()
    await titan.chat({ text: 'Read the restored alarm cadence.' })
    expect(alarms()).toHaveLength(3)
    stallClockOffsetMs += MINUTE
    await until({
      what: 'the two stopped alarms to repeat at ten minutes',
      check: () => alarms().length === 5,
    })
    expect(firstCounts()).toEqual([
      1,
      2,
    ])
    expect(secondCounts()).toEqual([
      1,
      2,
    ])
    await othrys.restart()
    stallClockOffsetMs += 10 * MINUTE
    await until({
      what: 'the persisted stopped counts to reach three',
      check: () => alarms().length === 7,
    })
    expect(firstCounts()).toEqual([
      1,
      2,
      3,
    ])
    expect(secondCounts()).toEqual([
      1,
      2,
      3,
    ])
    expect(waitCounts()).toEqual([1])
    stallClockOffsetMs += FOUR_HOURS
    await until({
      what: 'the wait alarm to retain its four-hour repeat',
      check: () => waitCounts().length === 2,
    })
    expect(waitCounts()).toEqual([
      1,
      2,
    ])
    await until({
      what: 'the stopped count before its explicit explanation',
      check: () => firstCounts().length === 4,
    })
    await workerLine({
      titan,
      key: a.id,
      line: 'needs-you: Explain this stop',
    })
    await workerLine({
      titan,
      key: a.id,
      line: 'note: Status explanation ended',
    })
    await until({
      what: 'a fresh alarm after the same-turn explanation ends',
      check: () => firstCounts().length === 5,
    })
    expect(firstCounts()).toEqual([
      1,
      2,
      3,
      4,
      1,
    ])
    const firstAlarms = alarms().filter(event => event.cardId === a.id)
    expect(new Set(firstAlarms.map(event => event.id)).size).toBe(5)
    await titan.owner({
      args: [
        'send',
        '--task',
        a.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose the next action',
      ],
    })
    await othrys.restart()
    stallClockOffsetMs += 9 * MINUTE
    await observeStallPolls()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        a.id,
        '--text',
        'Continue checking',
      ],
    })
    await titan.chat({ text: 'Read the resumed alarm cadence.' })
    expect(firstCounts()).toEqual([
      1,
      2,
      3,
      4,
      1,
    ])
    stallClockOffsetMs += MINUTE
    await until({
      what: 'the resumed count to continue consistently after restart',
      check: () => firstCounts().length === 6,
    })
    expect(firstCounts()).toEqual([
      1,
      2,
      3,
      4,
      1,
      2,
    ])
  },
)

test(
  'an untimed wait survives a silent later turn on the four-hour cadence',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'parked-wait',
    })
    await workerLine({
      titan,
      key: 'parked-wait',
      line: 'waiting: Leo schedules the backlog work',
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'start',
        'parked-wait',
      ],
    })
    stallClockOffsetMs += 20 * MINUTE
    await observeStallPolls()
    await titan.chat({ text: 'Read the parked work status.' })
    expect(main.received.some(text => text.includes('stopped:') && text.includes('parked-wait'))).toBe(false)
    stallClockOffsetMs += FOUR_HOURS
    await observeStallPolls()
    await titan.chat({ text: 'Read the still-running parked work.' })
    await observeStallPolls()
    expect(main.received.some(text => text.includes('wait recheck:') && text.includes('Leo schedules'))).toBe(false)
    held.release()
    await until({
      what: 'the untimed wait four-hour recheck',
      check: () => main.received.some(text => text.includes('wait recheck:') && text.includes('Leo schedules')),
    })
  },
)

test.each([
  { outcome: 'done' },
  { outcome: 'cancelled' },
])(
  '$outcome cards leave the owner waiting list and do not produce stopped alarms',
  async ({ outcome }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const { worker } = await titan.startTask({ key: 'owner-pause' })
    const task = await titan.task({ key: 'owner-pause' })
    await until({
      what: 'the worker to stop',
      check: () => worker.answered === 1,
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Approve this result',
      ],
    })
    stallClockOffsetMs = 20 * MINUTE
    await observeStallPolls()
    await titan.chat({ text: 'Read the owner decision before ending the task.' })
    expect(main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
    await titan.owner({
      args: [
        'outcome',
        task.id,
        outcome,
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await othrys.restart({})
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    const before = main.received.length
    await titan.chat({ text: 'Read the remaining owner decisions.' })
    stallClockOffsetMs += FOUR_HOURS
    await observeStallPolls()
    await titan.chat({ text: 'Read the remaining owner decisions again.' })
    expect(main.received.slice(before).some(text => text.includes('Waiting on the owner') || text.includes('owner wait:'))).toBe(false)
  },
)

test(
  'a refused turn produces one named alarm until a turn actually runs',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'refused-alarm',
    })
    const task = await titan.task({ key: 'refused-alarm' })
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for refused-alarm'),
      refuse: true,
      refusalReason: 'Synthetic harness refusal',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        task.id,
        '--harness',
        'codex',
      ],
    })
    await until({
      what: 'the refusal alarm to name the error',
      check: () => main.received.some(text => text.includes('refused') && text.includes('Synthetic harness refusal')),
    })
    const alarms = () => readEvents({
      titanId: titan.id,
      cardId: task.id,
      types: ['task.worker-alarm'],
    })
    await until({
      what: 'the refusal alarm to be durable',
      check: () => alarms().length === 1,
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: Separate investigation until 0',
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose an investigation',
      ],
    })
    await until({
      what: 'the independent wait recheck to be delivered',
      check: () => alarms().some(event => event.type === 'task.worker-alarm' && event.data.kind === 'wait-lapsed'),
    })
    expect(alarms()).toHaveLength(2)
    await othrys.restart()
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        task.id,
        '--text',
        'Use the saved investigation',
      ],
    })
    expect(loadTitan({ titanId: titan.id }).state.cards[task.id]?.needsYou).toBeFalsy()
    await titan.chat({ text: 'Read the refused worker status after the owner answer.' })
    await observeStallPolls()
    expect(alarms()).toHaveLength(2)
    await workerLine({
      titan,
      key: task.id,
      line: 'blocked: The refused turn needs investigation',
    })
    await observeStallPolls()
    await titan.chat({ text: 'Read the refused worker status after its report.' })
    await observeStallPolls()
    expect(alarms()).toHaveLength(2)
    await titan.owner({
      args: [
        'task',
        'hold',
        task.id,
        '--reason',
        'Discuss the refusal',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'release',
        task.id,
      ],
    })
    await observeStallPolls()
    await titan.chat({ text: 'Read the refused worker status after discussion.' })
    await observeStallPolls()
    expect(alarms()).toHaveLength(2)
    stallClockOffsetMs += 30 * MINUTE
    await othrys.restart()
    await observeStallPolls()
    await titan.chat({ text: 'Read the refused worker status.' })
    expect(alarms()).toHaveLength(2)
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Run after the refusal',
      ],
    })
    await until({
      what: 'a real turn without a status to resume ordinary alarms',
      check: () => alarms().length >= 3,
    })
    expect(alarms().at(-1)?.data).toMatchObject({
      kind: 'stopped',
      count: 1,
    })
  },
)

test(
  'idle observations and transcript writes do not postpone the turn-end alarm',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const { worker } = await titan.startTask({ key: 'idle-observations' })
    const task = await titan.task({ key: 'idle-observations' })
    await until({
      what: 'the worker turn to finish',
      check: () => worker.answered === 1,
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    const agent = shown.task.agent
    await titan.owner({
      args: [
        'push',
        '--key',
        task.id,
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent,
        activity: 'finished',
      }),
    })
    const changedAt = new Date(Date.now() + 10 * MINUTE)
    utimesSync(
      agent.transcriptPath,
      changedAt,
      changedAt,
    )
    stallClockOffsetMs = 2 * STALL_MS
    await until({
      what: 'the original turn-end alarm despite later observations',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

test.each([
  { line: 'note: Background progress' },
  { line: 'link: https://example.com result\nreply: Published' },
])(
  'a later $line ends an idle worker wait and repeated alarms demand inspection',
  async ({ line }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'watcher-ended-wait' })
    const task = await titan.task({ key: 'watcher-ended-wait' })

    const settleAlarm = async () => {
      await until({
        what: 'Titan to finish handling the alarm',
        check: () => main.answered >= main.received.length
          && loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.sessionActivity === 'finished',
      })
      await observeStallPolls()
    }

    await until({
      what: 'the worker to stop',
      check: () => worker.answered === 1,
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: Background job until 180',
    })
    stallClockOffsetMs += 2 * STALL_MS
    await observeStallPolls()
    const before = main.received.length
    await workerLine({
      titan,
      key: task.id,
      line,
    })
    await until({
      what: 'the watcher line to expose the unexplained stop',
      check: () => main.received.slice(before).some(text => text.includes(`(othrys-task:${task.id}) stopped:`) && text.includes('alarm 1')),
    })
    await settleAlarm()
    stallClockOffsetMs += 9 * MINUTE
    await observeStallPolls()
    await titan.chat({ text: 'Read the worker status at the nine-minute boundary.' })
    await settleAlarm()
    expect(main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`) && text.includes('alarm 2'))).toBe(false)
    await workerLine({
      titan,
      key: task.id,
      line: 'note: More background progress',
    })
    stallClockOffsetMs += MINUTE
    await until({
      what: 'the second alarm',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`) && text.includes('alarm 2')),
    })
    await settleAlarm()
    stallClockOffsetMs += 10 * MINUTE
    await until({
      what: 'deep inspection on the third alarm',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`) && text.includes('alarm 3; read its transcript and check its processes')),
    })
  },
)

test(
  'a working child explains an unknown parent, but idle observations alone do not',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -10 * MINUTE
    const { worker } = await titan.startTask({ key: 'child-progress' })
    const task = await titan.task({ key: 'child-progress' })
    await until({
      what: 'the parent turn to finish',
      check: () => worker.answered === 1,
    })
    const shown = await titan.owner({
      args: [
        'task',
        'show',
        task.id,
        '--full',
      ],
    })
    const agent = shown.task.agent
    const child = {
      ...agent,
      agentId: 'active-child',
      host: undefined,
    }
    await titan.owner({
      args: [
        'push',
        '--key',
        'active-child',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: child,
        activity: 'working',
      }),
    })
    await titan.owner({
      args: [
        'push',
        '--key',
        task.id,
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent,
        activity: 'unknown',
      }),
    })
    const before = main.received.length
    stallClockOffsetMs = 2 * STALL_MS
    await observeStallPolls()
    expect(main.received.slice(before).some(text => text.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
    await titan.owner({
      args: [
        'push',
        '--key',
        'active-child',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: child,
        activity: 'finished',
      }),
    })
    await until({
      what: 'the unknown idle parent to be surfaced',
      check: () => main.received.slice(before).some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

const pushActivity = ({
  titan,
  key,
  agent,
  activity,
}: {
  titan: Titan
  key: string
  agent: unknown
  activity: string
}) => titan.owner({
  args: [
    'push',
    '--key',
    key,
    '--file',
    '-',
  ],
  input: JSON.stringify({
    agent,
    activity,
  }),
})

const childActivity = ({
  titan,
  agentId,
}: {
  titan: Titan
  agentId: string
}) => Object.values(loadTitan({ titanId: titan.id }).state.sessions ?? {})
  .find(session => session.agent.agentId === agentId)?.sessionActivity

const stateText = ({ task }: { task: string }) => readFileSync(
  join(
    taskFolder({ task }),
    'state.md',
  ),
  'utf8',
)

const stateLine = ({ task }: { task: string }) => stateText({ task }).split('\n')
  .find(line => line.startsWith(`- ${task}`))

const staleChildTask = async ({ key }: { key: string }) => {
  const titan = await othrys.titan()
  await titan.startTask({ key })
  const task = await titan.task({ key })
  const agent = (await titan.owner({
    args: [
      'task',
      'show',
      task.id,
      '--full',
    ],
  })).task.agent
  const child = {
    ...agent,
    agentId: `${key}-child`,
    host: undefined,
  }

  return {
    titan,
    task,
    agent,
    child,
  }
}

test(
  'a needs-you card keeps the word of its working session',
  async () => {
    const {
      titan,
      task,
      agent,
    } = await staleChildTask({ key: 'needs-you-working' })
    await pushActivity({
      titan,
      key: task.id,
      agent,
      activity: 'working',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'needs-you: Which result do you prefer?',
    })
    await until({
      what: 'state.md to show the needs-you card with its working session',
      check: () => stateLine({ task: task.id })?.includes('· needs you · claude-code working'),
    })
  },
)

test.each([
  { activity: 'finished' },
  { activity: 'interrupted' },
])(
  'a sub-agent still working is ended when its root turn is $activity',
  async ({ activity }) => {
    const key = `root-${activity}`
    const {
      titan,
      task,
      agent,
      child,
    } = await staleChildTask({ key })
    await pushActivity({
      titan,
      key: `${key}-child`,
      agent: child,
      activity: 'working',
    })
    await until({
      what: 'the card to read running with a working worker word',
      check: () => stateLine({ task: task.id })?.includes('· running · claude-code working'),
    })
    await pushActivity({
      titan,
      key: task.id,
      agent,
      activity,
    })
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
  },
)

test(
  'a closed card reads done and ends its sub-agents, even when a late hook marks one working again',
  async () => {
    const {
      titan,
      task,
      child,
    } = await staleChildTask({ key: 'closed-stale' })
    await pushActivity({
      titan,
      key: 'closed-stale-child',
      agent: child,
      activity: 'working',
    })
    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
      ],
    })
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
    await pushActivity({
      titan,
      key: 'closed-stale-child',
      agent: child,
      activity: 'working',
    })
    expect((await titan.task({ key: 'closed-stale' })).status).toBe('done')
    expect(stateLine({ task: task.id })).toContain('· done ·')
  },
)

test(
  'a restart ends a sub-agent whose root already finished',
  async () => {
    const {
      titan,
      child,
    } = await staleChildTask({ key: 'restart-sweep' })
    await pushActivity({
      titan,
      key: 'restart-sweep-child',
      agent: child,
      activity: 'working',
    })
    await othrys.restart({})
    expect(childActivity({
      titan,
      agentId: child.agentId,
    })).toBe('ended')
    expect((await titan.task({ key: 'restart-sweep' })).status).not.toBe('running')
  },
)

test.each([
  {
    until: '2020-01-01T00:00:00.000Z',
    overdue: true,
  },
  {
    until: '2999-01-01T00:00:00.000Z',
    overdue: false,
  },
])(
  'state.md marks a waiting line whose until time has passed as overdue: $overdue',
  async ({
    until: waitUntil,
    overdue,
  }) => {
    const titan = await othrys.titan()
    const key = `wait-${overdue}`
    await titan.startTask({ key })
    const task = await titan.task({ key })
    await workerLine({
      titan,
      key,
      line: `waiting: CI is running until ${waitUntil}`,
    })
    await until({
      what: 'state.md to show the waiting line',
      check: () => stateText({ task: task.id }).includes('latest: CI is running'),
    })
    const text = stateText({ task: task.id })

    if (overdue) {
      expect(text).toContain(`(overdue since ${waitUntil})`)
    } else {
      expect(text).not.toContain('overdue')
    }
  },
)

test(
  'a waiting line from before the latest turn does not excuse its missing report',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'old-wait',
    })
    const task = await titan.task({ key: 'old-wait' })
    await workerLine({
      titan,
      key: task.id,
      line: 'waiting: Earlier job until 180',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        task.id,
      ],
    })
    await until({
      what: 'the old wait to trigger a stopped alarm',
      check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) stopped:`)),
    })
  },
)

test(
  'unanswered owner messages appear on wakes and are rechecked every four hours until replied',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await createTask({
      titan,
      key: 'owner-decision',
    })
    const task = await titan.task({ key: 'owner-decision' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Choose the export format',
      ],
    })
    stallClockOffsetMs += FOUR_HOURS
    await until({
      what: 'the unanswered message reminder',
      check: () => main.received.some(text => text.includes('owner wait:') && text.includes('Waiting on the owner (1):') && text.includes('Choose the export format')),
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'reply: Progress from another path',
    })
    await until({
      what: 'an ordinary reply wake to include owner waiting messages',
      check: () => main.received.some(text => text.includes('reply: Progress from another path') && text.includes('Waiting on the owner (1):')),
    })
    const count = main.received.filter(text => text.includes('owner wait:')).length
    stallClockOffsetMs += FOUR_HOURS
    await until({
      what: 'the repeated unanswered message reminder',
      check: () => main.received.filter(text => text.includes('owner wait:')).length > count,
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        task.id,
        '--text',
        'Use CSV',
      ],
    })
    const after = main.received.length
    stallClockOffsetMs += FOUR_HOURS
    await observeStallPolls()
    expect(main.received.slice(after).some(text => text.includes('owner wait:') || text.includes('Waiting on the owner (1):'))).toBe(false)
  },
)

test(
  'a restart keeps fresh waits quiet and wakes a deadline that passed while stopped',
  async () => {
    const { titan } = await watchedTitan()
    const keys = [
      'future',
      'open-ended',
      'expired',
    ]
    const tasks = new Map<string, string>()

    for (const key of keys) {
      await titan.startTask({ key })
      const task = await titan.task({ key })
      tasks.set(
        key,
        task.id,
      )
      let line = `waiting: ${key}`

      if (key === 'future') {
        line += ` until ${new Date(Date.now() + FOUR_HOURS).toISOString()}`
      } else if (key === 'expired') {
        line += ' until 5'
      }

      await workerLine({
        titan,
        key,
        line,
      })
    }

    await titan.owner({
      args: [
        'send',
        '--task',
        'expired',
        '--to-owner',
        '--text',
        'Is this preview ready?',
        '--actor',
        'titan',
      ],
    })

    await othrys.restart({
      restored: titan,
      whileStopped: () => {
        stallClockOffsetMs = 6 * MINUTE
      },
    })
    const heard = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .flatMap(text => text.split('\n'))
      .filter(line => line.includes('wait recheck:'))
    await until({
      what: 'the deadline that passed while stopped to be rechecked',
      check: () => heard().some(line => line.includes(`(othrys-task:${tasks.get('expired')})`)),
    })
    expect(heard().find(line => line.includes(`(othrys-task:${tasks.get('expired')})`))).toContain('check whether foreground listeners stopped')
    await observeStallPolls()
    expect(heard().filter(line => line.includes(`(othrys-task:${tasks.get('expired')})`))).toHaveLength(1)
    expect(heard().some(line => line.includes(`(othrys-task:${tasks.get('future')})`))).toBe(false)
    expect(heard().some(line => line.includes(`(othrys-task:${tasks.get('open-ended')})`))).toBe(false)
  },
)

test.each([
  { helper: 'off' },
  { helper: 'auto' },
])(
  'a restart preserves wait rechecks with the helper $helper',
  async ({ helper }) => {
    const { titan } = await watchedTitan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        helper,
      ],
    })
    const tasks: { id: string }[] = []

    for (const key of [
      'future',
      'open-ended',
      'expired',
    ]) {
      await titan.startTask({ key })
      const task = await titan.task({ key })
      tasks.push(task)
      let until = ''

      if (key === 'future') {
        until = ` until ${new Date(Date.now() + 7 * FOUR_HOURS).toISOString()}`
      } else if (key === 'expired') {
        until = ' until 5'
      }

      await workerLine({
        titan,
        key,
        line: `waiting: ${key}${until}`,
      })
    }

    for (const cycle of [
      1,
      2,
      3,
      4,
    ]) {
      othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('Granted tasks:'),
        reply: JSON.stringify({
          outcomes: tasks.map(task => ({
            task: task.id,
            status: 'still_waiting',
            summary: `The wait is unchanged at recheck ${cycle}.`,
          })),
        }),
      })
    }

    const heard = ({ id }: { id: string }) => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .flatMap(text => text.split('\n'))
      .filter(line => line.includes(`(othrys-task:${id}) wait recheck:`))

    stallClockOffsetMs = FOUR_HOURS + MINUTE
    await until({
      what: 'all three waits to be rechecked',
      check: () => tasks.every(task => heard(task).length === 1),
    })
    await until({
      what: 'the recheck turns to finish',
      check: () => othrys.claude.sessions
        .filter(session => session.env.OTHRYS_TITAN === titan.id)
        .every(session => session.answered === session.received.length),
    })
    stallClockOffsetMs += FOUR_HOURS
    await until({
      what: 'all three waits to be rechecked a second time',
      check: () => tasks.every(task => heard(task).length === 2),
    })
    await until({
      what: 'the second recheck to be saved and its turns to finish',
      check: () => {
        const state = loadTitan({ titanId: titan.id }).state

        return tasks.every(task => readEvents({
          titanId: titan.id,
          cardId: task.id,
          types: ['task.worker-alarm'],
        })
          .some(event => event.type === 'task.worker-alarm' && event.data.count === 2))
          && state.cards.$titan?.activity !== 'working'
          && Object.keys(state.helper?.runs ?? {}).length === 0
      },
    })

    const saved = readEvents({
      titanId: titan.id,
      types: ['task.worker-alarm'],
    })
    expect(saved).toHaveLength(6)
    expect(saved).toEqual(expect.arrayContaining(tasks.map(task =>
      expect.objectContaining({
        cardId: task.id,
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        data: expect.objectContaining({
          kind: 'wait-lapsed',
          count: 2,
          detail: expect.stringContaining('waiting:'),
        }),
      }))))

    await othrys.restart({ restored: titan })
    stallClockOffsetMs += MINUTE
    await observeStallPolls()

    for (const task of tasks) {
      expect(heard(task)).toHaveLength(2)
    }

    stallClockOffsetMs += FOUR_HOURS
    await until({
      what: 'all three waits to be rechecked on their preserved cadence',
      check: () => tasks.every(task => heard(task).length === 3),
    })

    for (const task of tasks) {
      expect(heard(task)[2]).toContain('(alarm 3)')
    }

    stallClockOffsetMs = 0

    for (const key of [
      'future',
      'open-ended',
      'expired',
    ]) {
      await workerLine({
        titan,
        key,
        line: 'waiting: a new build until 5',
      })
    }

    await othrys.restart({ restored: titan })
    await observeStallPolls()

    for (const task of tasks) {
      expect(heard(task)).toHaveLength(3)
    }

    stallClockOffsetMs = 6 * MINUTE
    await until({
      what: 'the new waits to be rechecked independently of the old waits',
      check: () => tasks.every(task => heard(task).length === 4),
    })

    for (const task of tasks) {
      expect(heard(task)[3]).not.toContain('(alarm ')
    }
  },
)

test(
  'a working worker that shows no progress is escalated with a count, then asks Titan for a deep look',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = titan.folder({ name: 'busy' })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for busy'),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Task busy',
        '--key',
        'busy',
        '--folder',
        folder,
        '--brief',
        'Brief for busy',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'busy',
      ],
    })
    const task = await titan.task({ key: 'busy' })
    const quiet = `(othrys-task:${task.id}) quiet: the worker has been working with no sign of life`

    await until({
      what: 'the first quiet alarm',
      check: () => mentions({
        received: main.received,
        text: quiet,
      }) === 1,
    })

    for (const alarm of [
      2,
      3,
    ]) {
      stallClockOffsetMs += STALL_MS * 2 ** alarm
      await until({
        what: `quiet alarm ${alarm}`,
        check: () => main.received.some(message => message.includes(quiet) && message.includes(`(alarm ${alarm}`)),
      })
    }

    const third = main.received.find(message => message.includes(quiet) && message.includes('(alarm 3'))
    expect(third).toContain('read its transcript and check its processes before nudging it again')
    const second = main.received.find(message => message.includes(quiet) && message.includes('(alarm 2'))
    expect(second).toEqual(expect.not.stringContaining('read its transcript'))
  },
)

test(
  'the routine helper takes a stopped worker and Titan is not woken for it',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Task routine-stop',
        '--key',
        'routine-stop',
        '--folder',
        titan.folder({ name: 'routine-stop' }),
      ],
    })
    const task = await titan.task({ key: 'routine-stop' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes(`othrys-task:${task.id}`),
      reply: JSON.stringify({
        outcomes: [
          {
            task: task.id,
            status: 'still_waiting',
            summary: 'Nudged the worker to report.',
          },
        ],
      }),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'routine-stop',
      ],
    })

    const granted = await until({
      what: 'the helper to take the stopped worker',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {})
        .find(run => run.tasks.includes(task.id)),
    })
    expect(granted).toBeDefined()
    await until({
      what: 'the helper-delivered alarm to be durable',
      check: () => readEvents({
        titanId: titan.id,
        cardId: task.id,
        types: ['task.worker-alarm'],
      }).length === 1,
    })
    await observeStallPolls()
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
  },
)

const REMINDER = 'You are ending your turn without a final line in '

const createTask = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const folder = titan.folder({ name: key })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--folder',
      folder,
      '--brief',
      `Brief for ${key}`,
    ],
  })

  return folder
}

test(
  'a Claude worker reports to Titan after a reminder and avoids the stall alarm',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'reminded',
    })
    const task = await titan.task({ key: 'reminded' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for reminded'),
      reminded: async () => appendFileSync(
        log,
        'done: Export written\n',
      ),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'reminded',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker to end its reminded turn',
      check: () => worker.answered === 1,
    })
    expect(worker.stopReminders).toEqual([expect.stringContaining(log)])

    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('declared: done: Export written')),
    })
    stallClockOffsetMs += 2 * STALL_MS
    await observeStallPolls()
    expect(main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`))).toBe(false)
  },
)

test.each([
  { line: 'done: Export written' },
  { line: 'waiting: CI' },
  { line: 'needs-you: Choose a format' },
  { line: 'blocked: Missing input' },
])(
  'a worker that writes "$line" just before it stops is not sent back',
  async ({ line }) => {
    const { titan } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'reported',
    })
    const task = await titan.task({ key: 'reported' })
    const log = prepareWorkerLogFile({ taskId: task.id })
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for reported'),
      beforeStop: () => appendFileSync(
        log,
        `${line}\n`,
      ),
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'reported',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker to end its turn',
      check: () => worker.answered === 1,
    })
    expect(worker.stopReminders).toEqual([])
  },
)

test(
  'a turn the owner started also needs a final status line',
  async () => {
    const { titan } = await watchedTitan()
    const { worker } = await titan.startTask({ key: 'chatted' })
    expect(worker.stopReminders).toHaveLength(1)

    await titan.owner({
      args: [
        'reply',
        'chatted',
        '--text',
        'Which file are you on?',
      ],
    })
    await until({
      what: 'the worker to answer the owner',
      check: () => worker.answered === 2,
    })
    expect(worker.stopReminders).toHaveLength(2)
  },
)

test(
  'a Codex worker ending its turn without a final line gets one follow-up turn, and the stopped alarm stays the backstop',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const folder = await createTask({
      titan,
      key: 'codex-silent',
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'codex-silent',
        '--harness',
        'codex',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    const task = await titan.task({ key: 'codex-silent' })
    await until({
      what: 'Titan to hear that the reminded worker stopped',
      check: () => main.received.some(message => message.includes(`(othrys-task:${task.id}) stopped:`)),
    })
    expect(worker.received).toHaveLength(2)
    expect(worker.received[1]).toContain(REMINDER)
    expect(worker.answered).toBe(2)
  },
)

const startInProject = async ({
  titan,
  key,
  landing,
}: {
  titan: Titan
  key: string
  landing: 'branch' | 'pr'
}) => {
  await createProject({
    titan,
    landing,
    name: key,
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      `Task ${key}`,
      '--key',
      key,
      '--project',
      key,
    ],
  })
  const started = await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })
  const copy = started.agent.folder as string
  // This hook runs first because unlanded work in the copy blocks Titan removal.
  onTestFinished(() => rmSync(
    copy,
    {
      recursive: true,
      force: true,
    },
  ))
  await titan.agent({ cwd: copy })

  return copy
}

const commit = ({ copy }: { copy: string }) => {
  writeFileSync(
    join(
      copy,
      'export.txt',
    ),
    'export\n',
  )
  git({
    cwd: copy,
    args: [
      'add',
      '.',
    ],
  })
  git({
    cwd: copy,
    args: [
      'commit',
      '-q',
      '-m',
      'export',
    ],
  })

  return git({
    cwd: copy,
    args: [
      'rev-parse',
      'HEAD',
    ],
  }).trim()
}

test(
  'a done line from a pull request task reaches Titan once, with what git shows is missing in its copy',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const copy = await startInProject({
      titan,
      key: 'pushless',
      landing: 'pr',
    })
    const head = commit({ copy })
    git({
      cwd: copy,
      args: [
        'config',
        'status.showUntrackedFiles',
        'no',
      ],
    })
    writeFileSync(
      join(
        copy,
        'draft.txt',
      ),
      'draft\n',
    )
    await workerLine({
      titan,
      key: 'pushless',
      line: 'done: Export written',
    })

    const done = 'declared: done: Export written. Git: '
    const heard = await until({
      what: 'Titan to hear the checked done line',
      check: () => main.received.find(message => message.includes(done)),
    })
    expect(heard).toContain(`${done}uncommitted changes in the copy; head ${head.slice(
      0,
      7,
    )} is on no origin branch; no pull request is linked`)

    git({
      cwd: copy,
      args: [
        'push',
        '-q',
        'origin',
        'HEAD:refs/heads/export',
      ],
    })
    await workerLine({
      titan,
      key: 'pushless',
      line: 'done: Export pushed\ndone: Export ready for review',
    })
    await until({
      what: 'Titan to hear the second checked done line',
      check: () => main.received.some(message => message.includes('declared: done: Export pushed. Git: uncommitted changes in the copy; no pull request is linked')),
    })
    await until({
      what: 'Titan to hear the next done line from the same append',
      check: () => main.received.some(message => message.includes('declared: done: Export ready for review. Git: uncommitted changes in the copy; no pull request is linked')),
    })
    expect(main.received.filter(message => message.includes('declared: done: Export written'))).toHaveLength(1)
  },
)

test(
  'a done line from a branch task with its work committed tells Titan nothing is missing',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const copy = await startInProject({
      titan,
      key: 'committed',
      landing: 'branch',
    })
    const head = commit({ copy })
    await workerLine({
      titan,
      key: 'committed',
      line: 'done: Export committed',
    })
    await until({
      what: 'Titan to hear the checked done line',
      check: () => main.received.some(message => message.includes(`declared: done: Export committed. Git: nothing missing at ${head.slice(
        0,
        7,
      )}`)),
    })
  },
)

test(
  'a done line Titan gives no outcome comes back at each recheck until the task gets one',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.startTask({ key: 'unreviewed' })
    const task = await titan.task({ key: 'unreviewed' })
    await workerLine({
      titan,
      key: 'unreviewed',
      line: 'done: Export written',
    })
    await until({
      what: 'Titan to hear the done line',
      check: () => main.received.some(message => message.includes('declared: done: Export written')),
    })
    const noOutcome = `(othrys-task:${task.id}) no outcome: the worker said "done: Export written" and the task has no outcome yet`
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(0)

    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":0}',
      ],
    })
    stallClockOffsetMs += MINUTE
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(0)
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":1}',
      ],
    })
    await until({
      what: 'the done line to come back after the recheck interval',
      check: () => mentions({
        received: main.received,
        text: noOutcome,
      }) === 1,
    })

    await observeStallPolls()
    stallClockOffsetMs += MINUTE
    await until({
      what: 'the done line to come back while the task still has no outcome',
      check: () => mentions({
        received: main.received,
        text: noOutcome,
      }) === 2,
    })

    await titan.owner({
      args: [
        'outcome',
        'unreviewed',
        'done',
        '--note',
        'Export written',
        '--actor',
        'titan',
      ],
    })
    stallClockOffsetMs += 2 * MINUTE
    await observeStallPolls()
    expect(mentions({
      received: main.received,
      text: noOutcome,
    })).toBe(2)
  },
)

const startHeld = async ({
  titan,
  key,
}: {
  titan: Titan
  key: string
}) => {
  const folder = await createTask({
    titan,
    key,
  })
  othrys.claude.plan({
    match: ({ text }) => text.includes(`Brief for ${key}`),
    hold: true,
  })
  await titan.owner({
    args: [
      'task',
      'start',
      key,
    ],
  })
  const task = await titan.task({ key })
  const worker = await titan.agent({ cwd: folder })
  await until({
    what: `${key} to receive its brief`,
    check: () => worker.received.length > 0,
  })

  return {
    folder,
    quiet: `(othrys-task:${task.id}) quiet: the worker has been working with no sign of life`,
  }
}

test(
  'a quiet worker whose folder is being written, as during a long test run, is not escalated until 4 hours of quiet',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    stallClockOffsetMs = -FOUR_HOURS
    onTestFinished(() => {
      stallClockOffsetMs = 0
    })
    const testing = await startHeld({
      titan,
      key: 'testing',
    })
    const resting = await startHeld({
      titan,
      key: 'resting',
    })
    const results = join(
      testing.folder,
      'test-results.json',
    )
    writeFileSync(
      results,
      '{}\n',
    )
    const writtenAt = new Date(Date.now() + STALL_MS)
    utimesSync(
      results,
      writtenAt,
      writtenAt,
    )
    stallClockOffsetMs = 2 * STALL_MS

    await until({
      what: 'the quiet alarm for the worker whose folder stays unchanged',
      check: () => mentions({
        received: main.received,
        text: resting.quiet,
      }) > 0,
    })
    expect(mentions({
      received: main.received,
      text: testing.quiet,
    })).toBe(0)

    await until({
      what: 'Titan to finish its turn, so the next alarm is not held behind it',
      check: () => main.answered === main.received.length,
    })
    stallClockOffsetMs += FOUR_HOURS
    const escalated = await until({
      what: 'the alarm for the writing worker once its quiet has lasted 4 hours',
      check: () => main.received.find(message => message.includes(testing.quiet)),
    })
    const testingAlarm = escalated.split('\n').find(line => line.includes(testing.quiet))
    expect(testingAlarm).toContain('its folder was last written')
  },
)

test(
  'a heartbeat brings Titan a result no turn finished reading, even under a later waiting line, and then rests',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    await titan.startTask({ key: 'buried' })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Ledger reconciled'),
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await workerLine({
      titan,
      key: 'buried',
      line: 'done: Ledger reconciled',
    })
    await until({
      what: 'the failed turn to end',
      check: () => main.received.some(text => text.includes('Ledger reconciled'))
        && loadTitan({ titanId: titan.id }).state.cards.$titan?.activity !== 'working',
    })
    await workerLine({
      titan,
      key: 'buried',
      line: 'waiting: the nightly export until 600',
    })
    await observeStallPolls()
    const heardByTitan = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
    const heard = heardByTitan().length

    stallClockOffsetMs += MINUTE
    await until({
      what: 'the heartbeat to bring the result back',
      check: () => heardByTitan().slice(heard)
        .some(text => text.includes('uncovered')
        && text.includes('done: Ledger reconciled')),
    })
    await until({
      what: 'that turn to be saved as shown',
      check: () => loadTitan({ titanId: titan.id }).state.contextNotes
        ?.every(note => !note.report || note.shown),
    })
    const surfaced = heardByTitan().length

    stallClockOffsetMs += 4 * MINUTE
    await observeStallPolls()
    await observeStallPolls()
    expect(heardByTitan()).toHaveLength(surfaced)
  },
)

test(
  'a quiet heartbeat backs off by doubling up to two hours, or the review interval when that is longer',
  () => {
    const minutes = ({
      base,
      quiet,
    }: {
      base: number
      quiet: number
    }) => heartbeatInterval({
      base: base * MINUTE,
      quiet,
    }) / MINUTE

    expect([
      0,
      1,
      2,
      3,
      4,
      5,
    ].map(quiet => minutes({
      base: 10,
      quiet,
    }))).toEqual([
      10,
      20,
      40,
      80,
      120,
      120,
    ])
    expect(minutes({
      base: 180,
      quiet: 2,
    })).toBe(180)
  },
)

const refreshPullRequest = async ({
  titan,
  key,
  checks,
  comments,
  head,
}: {
  titan: Titan
  key: string
  checks: string
  comments?: number
  head?: string
}) => {
  await titan.owner({
    args: [
      'task',
      'refresh-links',
      key,
    ],
  })

  return await until({
    what: `${key}'s pull request observation to refresh`,
    check: async () => {
      const { task } = await titan.owner({
        args: [
          'task',
          'show',
          key,
          '--full',
        ],
      })

      return task.links.find((link: Link) =>
        link.checks === checks && (comments === undefined || link.comments === comments)
        && (head === undefined || link.checksHead === head))
    },
  })
}

const stalledPullRequest = async ({
  titan,
  number,
  draft,
  checks,
  existingTask,
}: {
  titan: Titan
  number: number
  draft: boolean
  checks: string
  existingTask?: string
}) => {
  const key = existingTask ?? `pr-${number}`
  const file = join(
    github,
    'o',
    'shop',
    `${number}.json`,
  )
  writeFileSync(
    file,
    JSON.stringify({
      state: 'open',
      draft,
      checks,
    }),
  )

  if (existingTask === undefined) {
    await titan.startTask({ key })
  }

  await titan.owner({
    args: [
      'link',
      key,
      '--url',
      `https://github.com/o/shop/pull/${number}`,
    ],
  })
  await refreshPullRequest({
    titan,
    key,
    checks,
  })

  return {
    key,
    file,
  }
}

test.each([
  {
    number: 101,
    draft: true,
    checks: '1 passed, 1 total',
    recheck: true,
  },
  {
    number: 102,
    draft: false,
    checks: '0 passed, 1 total',
    recheck: true,
    checksPending: true,
  },
  {
    number: 103,
    draft: false,
    checks: '1 passed, 1 total',
    recheck: false,
  },
  {
    number: 105,
    draft: false,
    checks: '1 failed, 1 total',
    recheck: true,
  },
  {
    number: 106,
    draft: false,
    checks: '0 total',
    recheck: true,
  },
  {
    number: 107,
    draft: false,
    checks: '2 passed, 2 total',
    failingNumber: 108,
    recheck: true,
  },
])(
  'a done line with PR $number is rechecked only when its delivery is unfinished',
  async ({
    number,
    draft,
    checks,
    recheck,
    checksPending,
    failingNumber,
  }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { key } = await stalledPullRequest({
      titan,
      number,
      draft,
      checks,
    })

    if (failingNumber !== undefined) {
      await stalledPullRequest({
        titan,
        existingTask: key,
        number: failingNumber,
        draft: false,
        checks: '1 failed, 1 total',
      })
    }

    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 90',
    })
    await workerLine({
      titan,
      key,
      line: 'done: Side investigation finished',
    })
    await until({
      what: 'the done report to reach Titan',
      check: () => main.received.some(text => text.includes('declared: done: Side investigation finished')),
    })
    stallClockOffsetMs += (checksPending ? 21 : 2) * MINUTE
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) no outcome:`

    if (checksPending) {
      await until({
        what: 'long-pending checks to reach Titan alongside the done recheck',
        check: () => main.received.some(text => text.includes(`(othrys-task:${task.id}) checks:`)),
      })
    }

    if (recheck) {
      await until({
        what: 'unfinished PR delivery to be rechecked despite the done line',
        check: () => main.received.some(text => text.includes(alarm)),
      })
    } else {
      await observeStallPolls()
      expect(main.received.some(text => text.includes(alarm))).toBe(false)
    }
  },
)

test(
  'pending checks and expired waits stay visible with an unrelated unanswered owner message',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const { key } = await stalledPullRequest({
      titan,
      number: 109,
      draft: false,
      checks: '0 passed, 1 total',
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: A separate investigation until 10',
    })
    const { id } = await titan.task({ key })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--to-owner',
        '--text',
        'Which example should the worker use?',
        '--actor',
        'titan',
      ],
    })
    const pending = () => loadTitan({ titanId: titan.id }).state.cards[id]!.needsYou
    expect(pending()?.text).toBe('Which example should the worker use?')

    stallClockOffsetMs += 21 * MINUTE
    await until({
      what: 'pending checks to reach Titan while the gate is open',
      check: () => main.received.some(text => text.includes(`(othrys-task:${id}) checks:`)),
    })
    expect(pending()?.text).toBe('Which example should the worker use?')
    const heardWait = () => main.received.some(text =>
      text.includes(`(othrys-task:${id}) wait recheck:`))

    await until({
      what: 'the expired wait to reach Titan despite the unanswered message',
      check: heardWait,
    })
  },
)

test(
  'unchanged pending PR checks wake Titan before the declared wait and survive restart, then stop when settled',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    vi.setSystemTime(Date.now())
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number: 104,
      draft: true,
      checks: '0 passed, 1 total',
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: CI approval until 90',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`
    vi.setSystemTime(Date.now() + 19 * MINUTE)
    await observeStallPolls()
    expect(main.received.some(text => text.includes(alarm))).toBe(false)
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 1 total',
        comments: 1,
      }),
    )
    await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
      comments: 1,
    })
    await othrys.restart({ restored: titan })
    const titanSessions = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
    const heard = () => titanSessions().flatMap(session => session.received)
    const finishAlert = () => until({
      what: 'Titan to finish handling its pending-check alert',
      check: () => {
        const current = titanSessions().at(-1)

        return Boolean(current && current.answered === current.received.length)
      },
    })
    vi.setSystemTime(Date.now() + 2 * MINUTE)
    await until({
      what: 'pending checks to wake Titan after 20 minutes across a restart',
      check: () => heard().some(text => text.includes(alarm) && text.includes('still pending')),
    })
    const alarms = () => heard().filter(text => text.includes(alarm) && text.includes('still pending')).length
    await finishAlert()
    const count = alarms()
    await observeStallPolls()
    expect(alarms()).toBe(count)
    vi.setSystemTime(Date.now() + 20 * MINUTE)
    await until({
      what: 'pending checks to be rechecked after another 20 minutes',
      check: () => alarms() === count + 1,
    })
    await finishAlert()
    const repeated = alarms()
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '1 passed, 1 total',
      }),
    )
    const settled = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 1 total',
    })
    expect(settled.pendingChecksSince).toBeUndefined()
    vi.setSystemTime(Date.now() + 21 * MINUTE)
    await observeStallPolls()
    expect(alarms()).toBe(repeated)

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 1 total',
      }),
    )
    const pending = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
    })
    expect(pending.pendingChecksSince).toBe(new Date().toISOString())
    await observeStallPolls()
    expect(alarms()).toBe(repeated)

    vi.setSystemTime(Date.now() + 21 * MINUTE)
    await until({
      what: 'the new pending checks to wake Titan on their own deadline',
      check: () => alarms() === repeated + 1,
    })
    await finishAlert()
  },
)

test(
  'a current-head running workflow wakes Titan only after 45 minutes',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const number = 201
    const key = `run-${number}`
    const head = String(number).padEnd(
      40,
      'a',
    )
    const started = new Date().toISOString()
    const deadline = Date.parse(started) + 45 * MINUTE
    const workflowId = `${number}:1`
    writeFileSync(
      join(
        github,
        'o',
        'shop',
        `${number}.json`,
      ),
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 1 total',
        head,
        runs: [
          {
            id: number,
            check_suite_id: number,
            head_branch: 'feature',
            head_repository: { full_name: 'o/shop' },
            pull_requests: [{ number }],
            run_attempt: 1,
            head_sha: head,
            status: 'in_progress',
            created_at: started,
            run_started_at: started,
          },
        ],
      }),
    )
    await titan.startTask({ key })
    await titan.owner({
      args: [
        'link',
        key,
        '--url',
        `https://github.com/o/shop/pull/${number}`,
      ],
    })
    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 180',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })
    await until({
      what: 'the running current-head workflow to be saved with its start time',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })
        const link: Link | undefined = task.links[0]

        return link?.checksHead === head && link.pendingWorkflows?.some(run =>
          run.id === workflowId && run.status === 'in_progress' && run.since === started)
      },
    })
    await titan.chat({ text: 'Continue watching CI.' })
    await until({
      what: 'Titan to finish its turn',
      check: () => main.answered === main.received.length,
    })

    stallClockOffsetMs = deadline - MINUTE - Date.now()
    await observeStallPolls()
    expect(main.received.some(text => text.includes(alarm))).toBe(false)

    stallClockOffsetMs = deadline + MINUTE - Date.now()
    await until({
      what: 'the overdue running workflow to wake Titan',
      check: () => main.received.some(text => text.includes(alarm)
        && text.includes(`workflow ${workflowId} is in_progress`)),
    })
  },
)

test.each([
  {
    status: 'queued',
    number: 202,
  },
  {
    status: 'waiting',
    number: 203,
  },
])(
  'current-head $status workflows use their own start clock, reset on a push or rerun, and stop when settled',
  async ({
    status,
    number,
  }) => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const key = `run-${number}`
    const prUrl = `https://github.com/o/shop/pull/${number}`
    const file = join(
      github,
      'o',
      'shop',
      `${number}.json`,
    )
    const head = String(number).padEnd(
      40,
      'a',
    )
    const nextHead = String(number).padEnd(
      40,
      'b',
    )
    const started = Date.now() - 10 * MINUTE

    const writeRun = ({
      sha,
      since,
      state = status,
      attempt = 1,
      pushAfterView,
      actionsError = false,
      createdAt = new Date(started).toISOString(),
    }: {
      sha: string
      since: number | null
      state?: string
      attempt?: number
      pushAfterView?: {
        head: string
        checks: string
      }
      actionsError?: boolean
      createdAt?: string
    }) => {
      writeFileSync(
        file,
        JSON.stringify({
          state: 'open',
          draft: true,
          checks: state === 'completed' ? '1 passed, 1 total' : '0 passed, 1 total',
          head: sha,
          pushAfterView,
          actionsError,
          runs: [
            {
              id: number,
              check_suite_id: number,
              head_branch: 'feature',
              head_repository: { full_name: 'o/shop' },
              pull_requests: [{ number }],
              run_attempt: attempt,
              head_sha: sha,
              status: state,
              created_at: createdAt,
              run_started_at: since === null ? null : new Date(since).toISOString(),
            },
            {
              id: number + 1000,
              check_suite_id: number + 1000,
              head_branch: 'other',
              head_repository: { full_name: 'o/shop' },
              pull_requests: [{ number: number + 1000 }],
              run_attempt: 1,
              head_sha: sha,
              status: 'queued',
              created_at: new Date(0).toISOString(),
              run_started_at: null,
            },
          ],
        }),
      )
    }

    if (status === 'waiting') {
      writeRun({
        sha: head,
        since: started,
        pushAfterView: {
          head: nextHead,
          checks: '2 passed, 2 total',
        },
      })
      const pushed = await pullRequestStatus({ url: prUrl })
      expect(pushed?.head).toBe(nextHead)
      expect(pushed?.checks.summary).toBe('2 passed, 2 total')
    }

    writeRun({
      sha: head,
      since: status === 'queued' ? null : started,
      createdAt: status === 'queued' ? '' : undefined,
    })
    const { worker } = await titan.startTask({ key })
    await titan.owner({
      args: [
        'link',
        key,
        '--url',
        prUrl,
      ],
    })
    const initial = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
    })
    const initialLink: Link = initial
    expect(initialLink.pendingWorkflows?.map(run => run.id)).toEqual([`${number}:1`])
    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 180',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`
    const alarms = () => main.received.filter(text => text.includes(alarm)).length
    const finishTurn = () => until({
      what: 'Titan to finish its pending-check turn',
      check: () => main.answered === main.received.length,
    })
    await titan.chat({ text: 'Continue watching CI.' })
    await finishTurn()

    stallClockOffsetMs = (status === 'waiting' ? 11 : 21) * MINUTE

    await until({
      what: 'an overdue current-head run to wake Titan',
      check: () => alarms() === 1,
    })
    await finishTurn()

    if (status === 'waiting') {
      const correctedStart = started + MINUTE / 2
      writeRun({
        sha: head,
        since: correctedStart,
        state: 'queued',
      })
      await refreshPullRequest({
        titan,
        key,
        checks: '0 passed, 1 total',
      })
      await until({
        what: 'the overdue workflow to move from approval to the queue',
        check: async () => {
          const { task } = await titan.owner({
            args: [
              'task',
              'show',
              key,
              '--full',
            ],
          })

          return task.links[0]?.pendingWorkflows?.some((run: { status: string }) => run.status === 'queued')
        },
      })
      await finishTurn()
      await observeStallPolls()
      expect(alarms()).toBe(1)
    }

    stallClockOffsetMs = 0
    writeRun({
      sha: nextHead,
      since: Date.now(),
    })
    await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
      head: nextHead,
    })

    stallClockOffsetMs = 19 * MINUTE
    await observeStallPolls()
    expect(alarms()).toBe(1)
    stallClockOffsetMs = 21 * MINUTE
    await until({
      what: 'the new run to reach its own deadline',
      check: () => alarms() === 2,
    })
    await finishTurn()
    stallClockOffsetMs = 0
    const rerunSince = new Date().toISOString()

    if (status === 'queued') {
      writeRun({
        sha: nextHead,
        since: null,
        attempt: 2,
      })

      const readAttempt = async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })

        return task.links[0]?.pendingWorkflows?.find((run: NonNullable<Link['pendingWorkflows']>[number]) =>
          run.id === `${number}:2`)?.since
      }

      await refreshPullRequest({
        titan,
        key,
        checks: '0 passed, 1 total',
      })
      const observed = await until({
        what: 'the queued rerun to receive a first-observed clock',
        check: readAttempt,
      })
      expect(Date.parse(observed)).toBeGreaterThanOrEqual(Date.parse(rerunSince))
      await refreshPullRequest({
        titan,
        key,
        checks: '0 passed, 1 total',
      })
      stallClockOffsetMs = 19 * MINUTE
      await observeStallPolls()
      expect(await readAttempt()).toBe(observed)
      expect(alarms()).toBe(2)
      stallClockOffsetMs = 0
    }

    writeRun({
      sha: nextHead,
      since: Date.parse(rerunSince),
      attempt: 2,
    })
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        key,
      ],
    })
    await until({
      what: 'the same-head rerun to be observed',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })

        return task.links[0]?.pendingWorkflows?.some((run: {
          id: string
          since: string
        }) => run.id === `${number}:2` && run.since === rerunSince)
      },
    })
    stallClockOffsetMs = 19 * MINUTE
    await observeStallPolls()
    expect(alarms()).toBe(2)
    stallClockOffsetMs = 21 * MINUTE
    await until({
      what: 'the rerun to reach its own deadline',
      check: () => alarms() === 3,
    })
    await finishTurn()
    writeRun({
      sha: nextHead,
      since: Date.now(),
      state: 'completed',
      attempt: 2,
    })
    await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 1 total',
    })
    stallClockOffsetMs += 60 * MINUTE
    await observeStallPolls()
    expect(alarms()).toBe(3)

    if (status === 'waiting') {
      stallClockOffsetMs = 0
      writeFileSync(
        file,
        JSON.stringify({
          state: 'open',
          draft: true,
          head: nextHead,
          checks: '1 failed, 2 total',
          comments: 1,
          actionsError: true,
        }),
      )
      const updated = await refreshPullRequest({
        titan,
        key,
        checks: '1 failed, 2 total',
        comments: 1,
        head: nextHead,
      })
      expect(updated.workflowTimingUnavailable).toBe(true)
      await until({
        what: 'failed checks and new comments to reach the worker despite the Actions API failure',
        check: () => {
          const failed = worker.received.some(text => text.includes(`Checks failed on ${prUrl}`))
          const commented = worker.received.some(text => text.includes('1 new review comment'))

          return failed && commented
        },
      })
      stallClockOffsetMs = 21 * MINUTE
      await observeStallPolls()
      expect(alarms()).toBe(3)
    }
  },
)

test(
  'approval waits use the PR-associated attempt clock before a pending job exists',
  async () => {
    const {
      titan,
      main,
    } = await watchedTitan()
    const number = 205
    const {
      key,
      file,
    } = await stalledPullRequest({
      titan,
      number,
      draft: true,
      checks: '0 passed, 1 total',
    })
    const initial = await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
    })
    const head = initial.checksHead
    const started = new Date(Date.parse(initial.pendingChecksSince) + 15 * MINUTE).toISOString()
    await workerLine({
      titan,
      key,
      line: 'waiting: CI until 180',
    })
    const task = await titan.task({ key })
    const alarm = `(othrys-task:${task.id}) checks:`

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        draft: true,
        checks: '0 passed, 1 total',
        head,
        timingChecks: [],
        timingChecksError: true,
        runs: [
          {
            id: number,
            check_suite_id: number,
            head_branch: 'feature',
            head_repository: { full_name: 'o/shop' },
            pull_requests: [{ number }],
            run_attempt: 1,
            head_sha: head,
            status: 'waiting',
            created_at: started,
            run_started_at: started,
          },
        ],
      }),
    )
    await refreshPullRequest({
      titan,
      key,
      checks: '0 passed, 1 total',
    })
    await until({
      what: 'the approval attempt to be saved with its start time',
      check: async () => {
        const { task } = await titan.owner({
          args: [
            'task',
            'show',
            key,
            '--full',
          ],
        })
        const link: Link | undefined = task.links[0]

        return link?.pendingChecksSince === initial.pendingChecksSince
          && link?.pendingWorkflows?.some(run => run.id === `${number}:1` && run.since === started)
      },
    })
    await titan.chat({ text: 'Continue watching CI.' })
    await until({
      what: 'Titan to finish its turn',
      check: () => main.answered === main.received.length,
    })

    stallClockOffsetMs = 25 * MINUTE
    await observeStallPolls()
    expect(main.received.some(text => text.includes(alarm))).toBe(false)

    stallClockOffsetMs = 36 * MINUTE
    await until({
      what: 'the overdue approval attempt to wake Titan',
      check: () => main.received.some(text => text.includes(alarm)
        && text.includes(`workflow ${number}:1 is waiting`)),
    })
  },
)

test(
  'moving PR heads preserve saved checks and resume verification when stable',
  async () => {
    const { titan } = await watchedTitan()
    const key = 'moving-heads'
    const { worker } = await titan.startTask({ key })
    const { file } = await stalledPullRequest({
      titan,
      existingTask: key,
      number: 204,
      draft: false,
      checks: '1 passed, 1 total',
    })
    const saved = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 1 total',
    })
    expect(saved.checksHead).toBeDefined()

    const nextHead = 'd'.repeat(40)
    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        head: 'c'.repeat(40),
        checks: '1 failed, 1 total',
        title: 'Updated while pushing',
        comments: 1,
        pushAfterView: {
          head: nextHead,
          repeat: true,
        },
      }),
    )
    const moving = await refreshPullRequest({
      titan,
      key,
      checks: '1 passed, 1 total',
      comments: 1,
      head: saved.checksHead,
    })
    expect(moving.title).toBe('Updated while pushing')
    expect(moving.checksVerificationUnavailable).toBe(true)
    expect(readyForReview({ link: moving })).toBe(false)
    await until({
      what: 'comment updates to reach the worker while head verification is unavailable',
      check: () => worker.received.some(text => text.includes('1 new review comment')),
    })
    expect(worker.received.some(text => text.includes('Checks failed on'))).toBe(false)

    writeFileSync(
      file,
      JSON.stringify({
        state: 'open',
        head: nextHead,
        checks: '2 passed, 2 total',
        comments: 1,
      }),
    )
    const recovered = await refreshPullRequest({
      titan,
      key,
      checks: '2 passed, 2 total',
      head: nextHead,
    })
    expect(recovered.checksVerificationUnavailable).toBeUndefined()
    expect(readyForReview({ link: recovered })).toBe(true)
  },
)

test(
  'an alarm records its delivered count without restoring a cadence reset during delivery',
  async () => {
    const { titan } = await watchedTitan()
    stallClockOffsetMs = -FOUR_HOURS
    const { worker } = await titan.startTask({ key: 'delivery-reset' })
    const task = await titan.task({ key: 'delivery-reset' })
    await until({
      what: 'the worker to finish',
      check: () => worker.answered === 1,
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        '{"reviewMinutes":0}',
      ],
    })
    let clock = Date.now() + 2 * STALL_MS
    const messages: string[] = []
    const gate = Promise.withResolvers<void>()
    const heldGate = Promise.withResolvers<void>()
    onTestFinished(() => heldGate.resolve())
    onTestFinished(() => gate.resolve())
    const checks = () => createStallChecks({
      titanId: titan.id,
      stallDelay: STALL_MS,
      busyDelay: FOUR_HOURS,
      stallRepeatMax: FOUR_HOURS,
      now: () => clock,
      live: new Map(),
      queuedTitan: new Set(),
      closing: () => false,
      helper: {
        busy: () => false,
        offer: async () => false,
      },
      helperOpen: () => false,
      routeUpdates: () => ({ mainOnly: new Set() }),
      wakeStart: () => loadTitan({ titanId: titan.id }).state.seq,
      queuedSeqs: () => new Set(),
      wakeMain: async ({ text }) => {
        messages.push(text)

        if (messages.length === 3) {
          await gate.promise
        }

        if (messages.length === 5) {
          await heldGate.promise
        }
      },
    })
    const first = checks()
    onTestFinished(() => first.close())
    const alarms = () => readEvents({
      titanId: titan.id,
      cardId: task.id,
      types: ['task.worker-alarm'],
    }).filter(event => event.type === 'task.worker-alarm')
    await until({
      what: 'alarm one',
      check: () => alarms().length === 1,
    })
    clock += 10 * MINUTE
    await until({
      what: 'alarm two',
      check: () => alarms().length === 2,
    })
    clock += 10 * MINUTE
    await until({
      what: 'alarm three in delivery',
      check: () => messages.length === 3,
    })
    expect(messages[2]).toContain('(alarm 3;')
    await workerLine({
      titan,
      key: task.id,
      line: 'needs-you: Investigate this worker',
    })
    await workerLine({
      titan,
      key: task.id,
      line: 'note: Investigation continues',
    })
    first.close()
    gate.resolve()
    await until({
      what: 'the delivered third alarm saved',
      check: () => alarms().length === 3,
    })
    expect(alarms().map(event => event.data.count)).toEqual([
      1,
      2,
      3,
    ])
    await othrys.restart()
    const resumed = checks()
    onTestFinished(() => resumed.close())
    await until({
      what: 'a fresh alarm after the reset and restart',
      check: () => alarms().length === 4,
    })
    expect(alarms().map(event => event.data.count)).toEqual([
      1,
      2,
      3,
      1,
    ])
    clock += 10 * MINUTE
    await until({
      what: 'alarm two in delivery after restart',
      check: () => messages.length === 5,
    })
    expect(messages[4]).toContain('(alarm 2)')
    await titan.owner({
      args: [
        'task',
        'hold',
        task.id,
        '--reason',
        'Discuss this delivery',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'release',
        task.id,
      ],
    })
    resumed.close()
    heldGate.resolve()
    await until({
      what: 'the delivered alarm saved across a hold',
      check: () => alarms().length === 5,
    })
    expect(alarms().map(event => event.data.count)).toEqual([
      1,
      2,
      3,
      1,
      2,
    ])
    await othrys.restart()
    const afterHold = checks()
    onTestFinished(() => afterHold.close())
    await until({
      what: 'a fresh alarm after the hold and restart',
      check: () => alarms().length === 6,
    })
    expect(alarms().map(event => event.data.count)).toEqual([
      1,
      2,
      3,
      1,
      2,
      1,
    ])
    afterHold.close()
    const latest = alarms().at(-1)!
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => writer.append({
        event: {
          v: 1,
          seq: writer.state.seq + 1,
          id: 'legacy-stopped-alarm',
          actor: 'othrys',
          at: new Date(clock).toISOString(),
          cardId: task.id,
          type: 'task.worker-alarm',
          data: {
            alarm: latest.data.alarm,
            kind: 'stopped',
            count: 7,
            detail: 'An older producer delivered this alarm without a reset tag',
          },
        },
      }),
    })
    await othrys.restart()
    clock += 9 * MINUTE
    const legacy = checks()
    onTestFinished(() => legacy.close())
    await observeStallPolls()
    expect(alarms()).toHaveLength(7)
    clock += MINUTE
    await until({
      what: 'the legacy delivery count to continue after restart',
      check: () => alarms().length === 8,
    })
    expect(alarms().at(-1)?.data.count).toBe(8)
  },
)
