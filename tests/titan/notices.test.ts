// Runs for: apps/server/titan, apps/server/workers, apps/server/schedules, apps/server/schedules/notices.ts, apps/server/app
import { randomUUID } from 'node:crypto'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { loadTitan } from '#store/store.ts'
import { readEvents } from '#store/event-log.ts'
import { readSchedules } from '#schedules/read.ts'
import { deleteSchedule, recordSchedule } from '#schedules/files.ts'
import { NOTICE_QUIET_MS } from '#titan/notice-clock.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { startOthrys, until, type Othrys, type Titan, type AgentSession } from '../setup/othrys.ts'
import { useFakeClock } from '../setup/clock.ts'
import { workerLine } from '../setup/worker-log.ts'

const AT = '2027-01-01T00:00:00.000Z'
const HOUR = 60 * NOTICE_QUIET_MS
let app: Othrys
let now = Date.parse(AT)
let date: ReturnType<typeof useFakeClock>
const timers = new Set<{
  at: number
  fire(): void
}>()
const clock = {
  now: () => now,
  schedule: ({
    at,
    fire,
  }: {
    at: number
    fire(): void
  }) => {
    const timer = {
      at,
      fire,
    }
    timers.add(timer)

    return () => {
      timers.delete(timer)
    }
  },
}

beforeAll(async () => {
  app = await startOthrys({
    reminderScheduler: clock,
    stallNow: () => Date.parse(AT),
  })
})

beforeEach(() => {
  now = Date.parse(AT)
  date = useFakeClock({
    now: AT,
    dateOnly: true,
  })
})

function advance({ ms }: { ms: number }) {
  now += ms
  date.set({ at: new Date(now).toISOString() })

  for (const timer of [...timers]) {
    if (timer.at <= now) {
      timers.delete(timer)
      timer.fire()
    }
  }
}

const state = ({ titan }: { titan: Titan }) => loadTitan({ titanId: titan.id }).state
const notices = ({ titan }: { titan: Titan }) => (state({ titan }).contextNotes ?? [])
  .filter(note => note.wake?.kind === 'started' || note.wake?.kind === 'schedule')
const cleared = ({ titan }: { titan: Titan }) => until({
  what: 'the native notice-delivery receipt',
  check: () => notices({ titan }).length === 0,
})
const heard = ({ titan }: { titan: Titan }) => app.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
  .flatMap(session => session.received)
const finished = ({ main }: { main: AgentSession }) => until({
  what: 'Titan to finish its turn',
  check: () => main.answered === main.received.length
    && loadTitan({ titanId: main.env.OTHRYS_TITAN! }).state.cards[TITAN_CARD]?.sessionActivity === 'finished',
})
const quietTimer = ({ before = new Set() }: { before?: typeof timers } = {}) => until({
  what: 'the quiet minute to be armed',
  check: () => [...timers].find(timer => timer.at === now + NOTICE_QUIET_MS && !before.has(timer)),
})

async function watching() {
  const titan = await app.titan()
  onTestFinished(async () => {
    for (const saved of readSchedules()) {
      if (saved.schedule?.titanId === titan.id) {
        deleteSchedule({
          id: saved.id,
          actor: 'cli',
          now,
        })
      }
    }

    await titan.owner({
      args: [
        'titan',
        'remove',
        titan.id,
      ],
    })
  })
  const main = await titan.chat({ text: 'Watch the scheduled and manual work.' })
  await finished({ main })

  return {
    titan,
    main,
  }
}

async function start({
  titan,
  key,
  actor,
  command = false,
}: {
  titan: Titan
  key: string
  actor?: AgentSession
  command?: boolean
}) {
  const folder = titan.folder({ name: key })
  const created = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      key,
      '--title',
      `Task ${key}`,
      '--folder',
      folder,
      '--brief',
      `Synthetic worker ${key}`,
    ],
  })
  let release = () => {}

  if (command) {
    await titan.owner({
      args: [
        'titan',
        'set',
        '--command',
        'true',
      ],
    })
  } else {
    const hold = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(`Synthetic worker ${key}`),
      hold: true,
    })
    onTestFinished(hold.release)
    release = hold.release
  }

  const args = [
    'task',
    'start',
    key,
    ...(command ? [
      '--via',
      'command',
    ] : []),
  ]

  if (actor) {
    await titan.as({ session: actor }).run({ args })
  } else {
    await titan.owner({ args })
  }

  const worker = command ? undefined : await titan.agent({
    cwd: folder,
    received: true,
  })

  return {
    task: created.card.id as string,
    worker,
    release,
  }
}

test(
  'starts wait for a full free minute and all travel as plain lines in one turn',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const busy = app.claude.plan({
      titan: titan.id,
      text: 'Hold Titan while workers start.',
      hold: true,
    })
    onTestFinished(busy.release)
    await titan.chat({ text: 'Hold Titan while workers start.' })
    const first = await start({
      titan,
      key: 'first',
    })
    const second = await start({
      titan,
      key: 'second',
    })
    const before = main.received.length
    expect(notices({ titan })).toHaveLength(2)
    advance({ ms: NOTICE_QUIET_MS })
    await quietTimer()
    expect(main.received).toHaveLength(before)
    const busyTimers = new Set(timers)
    busy.release()
    await finished({ main })
    await quietTimer({ before: busyTimers })
    advance({ ms: NOTICE_QUIET_MS - 1 })
    expect(main.received).toHaveLength(before)
    advance({ ms: 1 })
    await until({
      what: 'one combined notice turn',
      check: () => main.received.length === before + 1,
    })
    const input = main.received.at(-1)!
    expect(input).toContain(first.task)
    expect(input).toContain(second.task)
    expect(input).toContain('started:')
    expect(input).not.toMatch(/record "[^"]+:started"/)
    await finished({ main })
    await cleared({ titan })
    advance({ ms: NOTICE_QUIET_MS * 2 })
    expect(main.received).toHaveLength(before + 1)
  },
)

test(
  'an owner turn takes waiting starts before the minute and they do not return after restart',
  async () => {
    const { titan } = await watching()
    const { task } = await start({
      titan,
      key: 'owner-context',
      command: true,
    })
    const pending = notices({ titan })
    expect(pending).toHaveLength(1)
    const main = await titan.chat({ text: 'Tell me about the work.' })
    await finished({ main })
    expect(main.received.at(-1)).toContain(task)
    expect(main.received.at(-1)).toContain('started:')
    await cleared({ titan })
    await app.restart({ restored: titan })
    const later = await titan.chat({ text: 'And after the restart?' })
    await finished({ main: later })
    expect(later.received.at(-1)).not.toContain('started:')
    await cleared({ titan })
  },
)

test(
  'a report drops its own stale start and takes another waiting start in the same turn',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const first = await start({
      titan,
      key: 'reported',
    })
    const second = await start({
      titan,
      key: 'still-working',
    })
    const batch = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('The audit is written.'),
      hold: true,
    })
    onTestFinished(batch.release)
    const before = main.received.length
    await workerLine({
      titan,
      key: first.task,
      line: 'reply: The audit is written.',
    })
    await until({
      what: 'the report and other start together',
      check: () => main.received.length > before,
    })
    const input = main.received.at(-1)!
    expect(input).toContain(second.task)
    expect(input).toContain('started:')
    expect(input).not.toContain(`worker session claude-code:${first.worker!.id}`)
    const reports = state({ titan }).contextNotes!.filter(note => note.report)
    await titan.as({ session: main }).run({
      args: [
        'titan',
        'processed',
        ...reports.map(note => note.id),
      ],
    })
    batch.release()
    await finished({ main })
    await cleared({ titan })
    advance({ ms: NOTICE_QUIET_MS * 2 })
    expect(main.received).toHaveLength(before + 1)
  },
)

test(
  'finished and completed workers cease to be news before the minute',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const { worker } = await titan.startTask({ key: 'finished' })
    await until({
      what: 'finished worker start to be dropped',
      check: () => !notices({ titan }).length,
    })
    expect(worker.answered).toBe(1)
    const { task } = await start({
      titan,
      key: 'closed',
    })
    await titan.owner({
      args: [
        'outcome',
        task,
        'done',
        '--note',
        'Synthetic work complete',
      ],
    })
    await cleared({ titan })
    const before = main.received.length
    advance({ ms: NOTICE_QUIET_MS * 2 })
    expect(main.received).toHaveLength(before)
  },
)

test(
  'Titan starts and session replacements stay quiet',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const {
      task,
      worker,
      release,
    } = await start({
      titan,
      key: 'known',
      actor: main,
    })
    expect(notices({ titan })).toEqual([])
    release()
    await until({
      what: 'the known worker to become idle before replacement',
      check: async () => {
        const current = await titan.owner({
          args: [
            'task',
            'show',
            task,
            '--full',
          ],
        })

        return current.task.sessionActivity === 'finished'
      },
    })
    const replacement = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Synthetic worker known'),
      hold: true,
    })
    onTestFinished(replacement.release)
    await titan.owner({
      args: [
        'task',
        'start',
        task,
        '--replace-session',
        `claude-code:${worker!.id}`,
      ],
    })
    expect(notices({ titan })).toEqual([])
    expect(readEvents({
      titanId: titan.id,
      cardId: task,
    }).filter(event =>
      event.type === 'task.session' && event.data.started)).toHaveLength(2)
  },
)

test(
  'restart keeps undelivered notices and joins them with a report in one real turn',
  async () => {
    const { titan } = await watching()
    const { task } = await start({
      titan,
      key: 'restart-context',
      command: true,
    })
    const receipt = notices({ titan })[0]!.id
    await app.restart({ restored: titan })
    expect(notices({ titan }).map(note => note.id)).toEqual([receipt])
    const report = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Other result',
      ],
    })
    const batch = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('The other result is ready.'),
      hold: true,
    })
    onTestFinished(batch.release)
    const before = heard({ titan }).length
    await workerLine({
      titan,
      key: report.card.id,
      line: 'reply: The other result is ready.',
    })
    await until({
      what: 'the report with saved start context',
      check: () => heard({ titan }).length > before,
    })
    const input = heard({ titan }).at(-1)!
    expect(input).toContain(task)
    expect(input).toContain('started:')
    expect(input).toContain('The other result is ready.')
    const main = await titan.agent({
      titan: true,
      received: true,
    })
    await titan.as({ session: main }).run({
      args: [
        'titan',
        'processed',
        ...state({ titan }).contextNotes!.filter(note => note.report).map(note => note.id),
      ],
    })
    batch.release()
    await finished({ main })
    await cleared({ titan })
    advance({ ms: NOTICE_QUIET_MS * 2 })
    expect(heard({ titan })).toHaveLength(before + 1)
  },
)

test(
  'a pause holds notices and a failed Titan is not resurrected by information',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    await start({
      titan,
      key: 'paused-context',
      command: true,
    })
    await titan.owner({ args: ['pause'] })
    const before = heard({ titan }).length
    advance({ ms: NOTICE_QUIET_MS * 2 })
    await quietTimer()
    expect(heard({ titan })).toHaveLength(before)
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the real resume summary',
      check: () => heard({ titan }).some(input => input.includes('Work resumed.')),
    })
    await finished({ main })
    await cleared({ titan })
    const failure = app.claude.plan({
      titan: titan.id,
      text: 'Fail this real turn.',
      claudeTurnError: 'Synthetic provider failure',
    })
    onTestFinished(failure.release)
    await titan.chat({ text: 'Fail this real turn.' })
    await until({
      what: 'the real turn failure to settle',
      check: () => state({ titan }).cards[TITAN_CARD]?.stopCause === 'failed',
    })
    await start({
      titan,
      key: 'failed-context',
      command: true,
    })
    const failed = heard({ titan }).length
    await app.restart({ restored: titan })
    expect(state({ titan }).cards[TITAN_CARD]?.stopCause).toBe('failed')
    advance({ ms: NOTICE_QUIET_MS * 2 })
    await quietTimer()
    expect(heard({ titan })).toHaveLength(failed)
    const resumed = await titan.chat({ text: 'Continue after that failure.' })
    await finished({ main: resumed })
    expect(resumed.received.at(-1)).toContain('failed-context')
    await cleared({ titan })
  },
)

test(
  'scheduled failures and owner skips are saved once and reach Titan together, also after a restart',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const busy = app.claude.plan({
      titan: titan.id,
      text: 'Hold while schedules run.',
      hold: true,
    })
    onTestFinished(busy.release)
    await titan.chat({ text: 'Hold while schedules run.' })
    const broken = randomUUID()
    const active = randomUUID()
    const hold = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hold this scheduled worker'),
      hold: true,
    })
    onTestFinished(hold.release)

    for (const [
      id,
      title,
      level,
      instructions,
    ] of [
        [
          broken,
          'Broken scheduled audit',
          'missing-level',
          'This cannot dispatch',
        ],
        [
          active,
          'Scheduled owner review',
          'simple',
          'Hold this scheduled worker',
        ],
      ]) {
      await titan.owner({
        args: [
          'schedule',
          '--id',
          id!,
          '--save',
          JSON.stringify({
            title,
            enabled: true,
            when: {
              kind: 'interval',
              firstAt: AT,
              hours: 1,
            },
            action: {
              kind: 'worker',
              instructions,
              level,
            },
          }),
        ],
      })
    }

    const saved = ({ id }: { id: string }) => readSchedules().find(item => item.id === id)!
    await until({
      what: 'the failed start notice receipt',
      check: () => saved({ id: broken }).runs[0]?.noticeQueued,
    })
    await until({
      what: 'the first scheduled worker',
      check: () => saved({ id: active }).runs[0]?.status === 'started',
    })
    const task = saved({ id: active }).runs[0]!.taskId!
    await workerLine({
      titan,
      key: task,
      line: 'waiting: owner: Decide on the audit scope',
    })
    advance({ ms: HOUR })
    await until({
      what: 'both schedule outcomes to be queued',
      check: () => saved({ id: active }).runs.at(-1)?.noticeQueued
    && saved({ id: broken }).runs.length === 2 && saved({ id: broken }).runs.at(-1)?.noticeQueued,
    })
    expect(notices({ titan }).filter(note => note.episode?.endsWith(':notice'))).toHaveLength(3)
    const before = main.received.length
    const busyTimers = new Set(timers)
    busy.release()
    await finished({ main })
    await quietTimer({ before: busyTimers })
    advance({ ms: NOTICE_QUIET_MS })
    await until({
      what: 'the scheduled outcomes to reach Titan together',
      check: () => main.received.length > before,
    })
    await finished({ main })
    const input = main.received.at(-1)!
    const failedRun = saved({ id: broken }).runs[0]!
    const repeatedFailure = saved({ id: broken }).runs[1]!
    const skippedRun = saved({ id: active }).runs[1]!
    expect(input).toContain(`run ${failedRun.id}:`)
    expect(input).toContain(`run ${repeatedFailure.id}:`)
    expect(input).toContain(`run ${skippedRun.id}:`)
    expect(input).toContain('Broken scheduled audit')
    expect(input).toContain('Failed to start.')
    expect(input).toContain('Previous run still needs you')
    expect(input).toContain(`?schedule=${active}`)
    expect(main.received).toHaveLength(before + 1)
    await app.restart({
      restored: titan,
      whileStopped: () => {
        recordSchedule({
          saved: saved({ id: broken }),
          actor: 'cli',
          now,
          change: {
            t: 'schedule.run',
            run: {
              ...failedRun,
              noticeQueued: false,
            },
          },
        })
      },
    })
    await until({
      what: 'the uncertain receipt to be recovered',
      check: () => saved({ id: broken }).runs[0]?.noticeQueued,
    })
    expect(notices({ titan }).filter(note => note.wake?.kind === 'schedule')).toEqual([])
    expect(readEvents({ titanId: titan.id }).filter(event => event.id === `schedule:${failedRun.id}:notice`)).toHaveLength(1)
  },
)

test(
  'notices never spend a turn while Titan waits for its full account',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const refusal = app.claude.plan({
      titan: titan.id,
      text: 'Wait for account room.',
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2099-01-01T00:00:00Z') / 1000,
      },
    })
    onTestFinished(refusal.release)
    await titan.chat({ text: 'Wait for account room.' })
    await until({
      what: 'Titan to wait for its account',
      check: () => !!state({ titan }).accountWaits?.['claude:test'],
    })
    await start({
      titan,
      key: 'quota-context',
      command: true,
    })
    const before = main.received.length
    advance({ ms: NOTICE_QUIET_MS * 2 })
    await quietTimer()
    expect(main.received).toHaveLength(before)
    expect(notices({ titan })).toHaveLength(1)
  },
)

test(
  'Titan hears of schedules others make, change, move and delete, each once and in its latest words, and not of its own',
  async () => {
    const {
      titan,
      main,
    } = await watching()
    const other = await app.titan()
    onTestFinished(async () => {
      await other.owner({
        args: [
          'titan',
          'remove',
          other.id,
        ],
      })
    })
    const busy = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Hold while schedules change.'),
      hold: true,
    })
    onTestFinished(busy.release)
    await titan.chat({ text: 'Hold while schedules change.' })
    const id = randomUUID()
    const own = randomUUID()
    const change = ({
      id,
      args,
      as = titan.owner,
    }: {
      id: string
      args: string[]
      as?: Titan['owner']
    }) => as({
      args: [
        'schedule',
        '--id',
        id,
        ...args,
      ],
    })
    const definition = ({ days }: { days: number[] }) => JSON.stringify({
      title: 'Update the packages',
      enabled: true,
      when: {
        kind: 'weekdays',
        firstDate: '2027-01-02',
        time: '14:00',
        days,
      },
      action: {
        kind: 'worker',
        instructions: 'Update what is safe',
      },
    })
    const told = () => notices({ titan }).map(note => note.text)
    await change({
      id: own,
      args: [
        '--save',
        definition({ days: [2] }),
        '--actor',
        'titan',
      ],
    })
    await change({
      id,
      args: [
        '--save',
        definition({ days: [1] }),
      ],
    })
    await change({
      id,
      args: [
        '--save',
        definition({
          days: [
            1,
            4,
          ],
        }),
      ],
    })
    await change({
      id,
      args: [
        '--save',
        definition({
          days: [
            1,
            4,
          ],
        }),
      ],
    })
    expect(told()).toEqual([expect.stringMatching(/Update the packages.* · new · Mon, Thu at 14:00 · new worker$/)])
    const before = main.received.length
    const busyTimers = new Set(timers)
    busy.release()
    await finished({ main })
    await quietTimer({ before: busyTimers })
    advance({ ms: NOTICE_QUIET_MS })
    await until({
      what: 'the new schedule to reach Titan',
      check: () => main.received.length > before,
    })
    await finished({ main })
    expect(main.received.at(-1)).toContain('Mon, Thu at 14:00')
    await cleared({ titan })
    await change({
      id,
      args: [
        '--enabled',
        'off',
      ],
    })
    expect(told()).toEqual([expect.stringContaining('turned off')])
    await change({
      id,
      args: [
        '--move-to',
        other.id,
      ],
    })
    expect(told()).toEqual([expect.stringContaining('moved to another Titan')])
    expect(notices({ titan: other }).map(note => note.text)).toEqual([expect.stringContaining(' · new · ')])
    await change({
      id,
      args: ['--delete'],
      as: other.owner,
    })
    expect(notices({ titan: other }).map(note => note.text)).toEqual([expect.stringContaining(' · deleted')])
  },
)
