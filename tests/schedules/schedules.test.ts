// Runs for: apps/server/schedules, apps/server/tasks/reminder-scheduler.ts, apps/server/app/clock-jump.ts, apps/server/cli/commands/schedule.ts, apps/server/store/log.ts, apps/server/connection/page-command.ts, apps/server/app/server-tick.ts
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { appendLog } from '#store/log.ts'
import { othrysHome, privateDir } from '#store/storage.ts'
import { startOthrys, openPage, operation, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { readSchedules } from '#schedules/read.ts'
import { createScheduleClock, startScheduledWorker } from '#schedules/clock.ts'
import { systemReminderScheduler } from '#tasks/reminder-scheduler.ts'
import { recordSchedule, deleteSchedule } from '#schedules/files.ts'
import { watchSchedules } from '#schedules/changes.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan } from '#store/store.ts'
import { readNotifications } from '#notifications/files.ts'
import { readEvents } from '#store/event-log.ts'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { applyDecision } from '#store/decision.ts'
import { withWriter } from '#store/writer.ts'
import { titanEvent } from '#titan/titan.ts'
import type { TitanState } from '#store/model.ts'
import { moveSavedBells } from '#schedules/saved-bells.ts'
import { workerLine } from '../setup/worker-log.ts'
import type { ScheduleCalendar } from '#schedules/calendar.ts'
import type { SchedulePage } from '#schedules/schedules.service.ts'
import type { Schedule } from '#schedules/model.ts'
import { useFakeClock } from '../setup/clock.ts'

const SCHEDULE = '11111111-1111-4111-8111-111111111111'
const RUN = '22222222-2222-4222-8222-222222222222'
const AT = '2026-12-28T03:00:00.000Z'

const CLOCK_AT = '2027-01-01T00:00:00.000Z'
const HOUR = 60 * 60_000
let app: Othrys
let now = Date.parse(CLOCK_AT)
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

const advance = ({ at }: { at: string }) => {
  now = Date.parse(at)
  date.set({ at })

  for (const timer of [...timers]) {
    if (timer.at <= now) {
      timers.delete(timer)
      timer.fire()
    }
  }
}

const saved = ({ id }: { id: string }) => readSchedules().find(item => item.id === id)!
const latest = async ({
  id,
  count = 1,
}: {
  id: string
  count?: number
}) => until({
  what: 'the scheduled run to be saved',
  check: () => {
    const runs = saved({ id })?.runs

    return runs?.length === count && runs.at(-1)?.status !== 'pending' && runs.at(-1)
  },
})
const save = ({
  titan,
  id,
  when,
  action = {
    kind: 'reminder',
    text: 'Read the guide',
  },
  enabled = true,
  title = 'Review the guide',
}: {
  titan: Titan
  id: string
  when: unknown
  action?: unknown
  enabled?: boolean
  title?: string
}) => titan.owner({
  args: [
    'schedule',
    '--id',
    id,
    '--save',
    JSON.stringify({
      title,
      enabled,
      when,
      action,
    }),
  ],
})

beforeAll(async () => {
  app = await startOthrys({
    reminderScheduler: clock,
    clockCheckMs: 100,
  })
  const titan = await app.titan()
  const root = join(
    othrysHome(),
    'schedules',
  )
  expect(existsSync(root)).toBe(false)
  expect(await titan.owner({
    args: [
      'schedule',
      '--full',
    ],
  })).toMatchObject({ schedules: [] })
  expect(existsSync(root)).toBe(false)
})

beforeEach(() => {
  date = useFakeClock({
    now: CLOCK_AT,
    dateOnly: true,
  })
})

afterEach(() => {
  for (const schedule of readSchedules()) {
    deleteSchedule({
      id: schedule.id,
      actor: 'cli',
      now,
    })
  }

  now = Date.parse(CLOCK_AT)
  vi.unstubAllEnvs()
})

test(
  'schedule reads use the log across a restart and an older home needs no schedule folder',
  async () => {
    const titan = await app.titan()
    const root = join(
      othrysHome(),
      'schedules',
    )
    expect(await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })).toMatchObject({ schedules: [] })
    const folder = join(
      root,
      `2026-12-28-0300--${SCHEDULE}`,
    )
    privateDir({ dir: folder })
    const path = join(
      folder,
      'schedule.log',
    )
    const schedule = {
      id: SCHEDULE,
      title: 'Review the guide',
      titanId: titan.id,
      enabled: true,
      action: {
        kind: 'reminder',
        text: 'Read the updated guide',
      },
      when: {
        kind: 'once',
        at: AT,
      },
    }
    let position = appendLog({
      path,
      after: {
        bytes: 0,
        n: 0,
      },
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'create',
          schedule,
        },
      ],
    })
    writeFileSync(
      join(
        folder,
        'schedule.json',
      ),
      JSON.stringify({
        ...schedule,
        title: 'Stale cache',
      }),
    )
    const pending = {
      id: RUN,
      scheduleId: SCHEDULE,
      dueAt: AT,
      recordedAt: AT,
      late: false,
      status: 'pending',
    }
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'daemon',
          t: 'schedule.run',
          id: 'prepare',
          run: pending,
        },
        {
          at: AT,
          by: 'daemon',
          t: 'schedule.run',
          id: 'notify',
          run: {
            ...pending,
            status: 'due',
            notification: 'queued',
          },
        },
      ],
    })
    const expected = {
      schedule,
      runs: [
        {
          ...pending,
          status: 'due',
          notification: 'queued',
        },
      ],
    }
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject(expected)
    const page = await openPage({
      port: app.port(),
      titanId: titan.id,
    })

    try {
      expect(await page.send({
        name: 'schedule',
        args: [
          '--id',
          SCHEDULE,
        ],
      })).toMatchObject({
        type: 'receipt',
        ...expected,
      })
    } finally {
      page.close()
    }

    await app.restart({ restored: titan })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject(expected)
    const other = await app.titan()
    expect(await other.owner({
      args: [
        'schedule',
        '--full',
      ],
    })).toMatchObject({ schedules: [] })
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'disable',
          schedule: {
            ...schedule,
            enabled: false,
            action: {
              kind: 'worker',
              instructions: 'Check the guide',
              level: 'medium',
            },
          },
        },
      ],
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject({
      schedule: {
        enabled: false,
        action: {
          kind: 'worker',
          instructions: 'Check the guide',
          level: 'medium',
        },
      },
    })
    position = appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.deleted',
          id: 'delete',
          scheduleId: SCHEDULE,
        },
      ],
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })).toMatchObject({ schedules: [] })
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        SCHEDULE,
      ],
    })).toMatchObject({ code: 'NOT_FOUND' })
    appendLog({
      path,
      after: position,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'schedule.saved',
          id: 'wrong-folder',
          schedule: {
            ...schedule,
            id: '33333333-3333-4333-8333-333333333333',
          },
        },
      ],
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })).toMatchObject({
      schedules: [
        {
          id: SCHEDULE,
          issue: expect.stringContaining('Unreadable schedule record'),
        },
      ],
    })
  },
)

test(
  'one unreadable schedule leaves others usable, repairs torn tails and pages old runs',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      enabled: false,
      when: {
        kind: 'interval',
        firstAt: CLOCK_AT,
        hours: 1,
      },
    })
    const item = saved({ id })
    const path = join(
      item.folder,
      'schedule.log',
    )
    const runs = Array.from(
      { length: 120 },
      (
        _,
        index,
      ) => ({
        id: randomUUID(),
        scheduleId: id,
        dueAt: new Date(now + index * HOUR).toISOString(),
        recordedAt: CLOCK_AT,
        late: false,
        status: 'due',
        notification: 'queued',
      }),
    )
    const position = appendLog({
      path,
      after: item.position,
      entries: runs.map(run => ({
        t: 'schedule.run',
        run,
        by: 'daemon',
        at: CLOCK_AT,
        id: randomUUID(),
      })),
    })
    appendFileSync(
      path,
      '{"n":',
    )
    const recent = await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
      ],
    })
    expect(recent.runs).toHaveLength(50)
    expect(recent.runs[0].id).toBe(runs.at(-1)!.id)
    expect(readFileSync(path).length).toBe(position.bytes)
    const cache = JSON.parse(readFileSync(
      join(
        item.folder,
        'schedule.json',
      ),
      'utf8',
    ))
    expect(cache.runs).toHaveLength(50)
    expect(cache.technical.position).toEqual(position)
    await app.restart({ restored: titan })
    const older = await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--before',
        recent.before,
      ],
    })
    expect(older.runs).toHaveLength(50)
    expect(older.runs[0].id).toBe(runs[69]!.id)
    const oldest = await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--before',
        older.before,
      ],
    })
    expect(oldest.runs.map((run: { id: string }) => run.id)).toEqual(runs.slice(
      0,
      20,
    ).reverse()
      .map(run => run.id))
    expect(oldest.before).toBeUndefined()
    const broken = randomUUID()
    await save({
      titan,
      id: broken,
      enabled: false,
      when: {
        kind: 'once',
        at: CLOCK_AT,
      },
    })
    const damaged = saved({ id: broken })
    const badPath = join(
      damaged.folder,
      'schedule.log',
    )
    appendFileSync(
      badPath,
      `${JSON.stringify({
        n: damaged.position.n + 1,
        v: 999,
        by: 'daemon',
        t: 'future.schedule',
        at: CLOCK_AT,
        id: 'future',
      })}\n{"n":`,
    )
    const before = readFileSync(
      badPath,
      'utf8',
    )
    const list = await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })
    expect(list.schedules).toEqual(expect.arrayContaining([
      expect.objectContaining({ id }),
      expect.objectContaining({
        id: broken,
        issue: expect.stringContaining('newer log version'),
      }),
    ]))
    await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })
    expect(readFileSync(
      badPath,
      'utf8',
    )).toBe(before)
    const logs = join(
      othrysHome(),
      'logs',
    )
    await flushLogs()
    const diagnostics = readdirSync(logs).filter(name => name.endsWith('.jsonl'))
      .flatMap(name => readFileSync(
        join(
          logs,
          name,
        ),
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line)))
    expect(diagnostics.filter(line => line.operation === 'schedules.read' && line.correlationId === broken)).toHaveLength(1)
    await titan.owner({
      args: [
        'schedule',
        '--id',
        broken,
        '--delete',
      ],
    })
    expect(readSchedules().some(schedule => schedule.id === broken)).toBe(false)
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        randomUUID(),
        '--save',
        JSON.stringify({
          title: 'Invalid interval',
          enabled: true,
          when: {
            kind: 'interval',
            firstAt: CLOCK_AT,
            hours: 1.5,
          },
          action: {
            kind: 'reminder',
            text: 'Read',
          },
        }),
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    recordSchedule({
      saved: saved({ id }),
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.saved',
        schedule: {
          ...saved({ id }).schedule!,
          titanId: 'removed-titan',
        },
      },
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
      ],
    })).toMatchObject({ issue: 'Titan was removed' })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--move-to',
        titan.id,
      ],
    })
    recordSchedule({
      saved: saved({ id }),
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.saved',
        schedule: {
          ...saved({ id }).schedule!,
          action: {
            kind: 'worker',
            project: 'Removed project',
            instructions: 'Read the guide',
            level: 'simple',
          },
        },
      },
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
      ],
    })).toMatchObject({ issue: 'Project was removed' })
  },
)

const messages = ({
  titan,
  schedule,
}: {
  titan: Titan
  schedule: string
}) => readEvents({ titanId: titan.id }).flatMap(event => event.type === 'titan.wakes-observed'
  ? event.data.items.filter(item => item.reason.kind === 'reminder due'
    && item.reason.detail?.includes(schedule)) : [])

test(
  'a message reaches its Titan once, also after a restart in the middle and while Titan is paused',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 1,
      },
    })
    expect(saved({ id }).runs).toHaveLength(0)
    advance({ at: '2027-01-01T04:30:00.000Z' })
    const first = await latest({ id })
    expect(first).toMatchObject({
      dueAt: '2027-01-01T04:00:00.000Z',
      late: true,
      status: 'due',
    })
    expect(messages({
      titan,
      schedule: id,
    })).toEqual([
      expect.objectContaining({
        mainOnly: true,
        reason: {
          kind: 'reminder due',
          detail: expect.stringMatching(/^Read the guide\n.*late, due 2027-01-01T04:00:00/),
        },
      }),
    ])
    expect(readNotifications()?.notices[first.id]).toBeUndefined()
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const item = saved({ id })
        appendLog({
          path: join(
            item.folder,
            'schedule.log',
          ),
          after: item.position,
          entries: [
            {
              t: 'schedule.run',
              run: {
                ...first,
                status: 'pending',
              },
              by: 'daemon',
              at: first.recordedAt,
              id: randomUUID(),
            },
          ],
        })
      },
    })
    expect((await latest({ id })).id).toBe(first.id)
    expect(messages({
      titan,
      schedule: id,
    })).toHaveLength(1)
    await titan.owner({ args: ['pause'] })
    advance({ at: '2027-01-01T10:30:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({
      status: 'due',
      late: true,
      dueAt: '2027-01-01T10:00:00.000Z',
    })
    expect(messages({
      titan,
      schedule: id,
    })).toHaveLength(2)
    await titan.owner({ args: ['resume'] })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'off',
      ],
    })
    advance({ at: '2027-01-02T10:30:00.000Z' })
    await app.restart({ restored: titan })
    expect(saved({ id }).runs).toHaveLength(2)
  },
)

test.for([
  {
    what: 'an hour',
    wait: HOUR,
  },
  {
    what: 'ninety days',
    wait: 90 * 24 * HOUR,
  },
])(
  'a moment $what away is waited for with one timer that fires at that moment and never before',
  ({ wait }) => {
    vi.useRealTimers()
    const time = useFakeClock({ now: CLOCK_AT })
    let fired = 0
    systemReminderScheduler.schedule({
      at: Date.parse(CLOCK_AT) + wait,
      fire: () => {
        fired++
      },
    })
    expect(vi.getTimerCount()).toBe(1)
    time.advance({ ms: wait - 1 })
    expect(fired).toBe(0)
    expect(vi.getTimerCount()).toBe(1)
    time.advance({ ms: 1 })
    expect(fired).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  },
)

test(
  'cancelling a distant moment stops every later part of its wait',
  () => {
    vi.useRealTimers()
    const time = useFakeClock({ now: CLOCK_AT })
    const wait = 90 * 24 * HOUR
    let fired = 0
    const cancel = systemReminderScheduler.schedule({
      at: Date.parse(CLOCK_AT) + wait,
      fire: () => {
        fired++
      },
    })
    time.advance({ ms: wait / 2 })
    cancel()
    time.advance({ ms: wait })
    expect(fired).toBe(0)
  },
)

test(
  'a computer clock that was set makes every Titan work out its schedules again',
  async () => {
    const closing = new AbortController()
    onTestFinished(() => closing.abort())
    let workedOut = 0
    watchSchedules({
      changed: () => {
        workedOut++
      },
      closing: closing.signal,
    })
    date.set({ at: '2027-01-01T03:10:00.000Z' })
    await until({
      what: 'the set clock to be noticed',
      check: () => workedOut > 0,
    })
  },
)

test(
  'a message that cannot be queued is recorded as failed and holds back no later run',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 1,
      },
    })
    await app.restart({
      restored: titan,
      whileStopped: () => {
        const item = saved({ id })
        const schedule = item.schedule!
        recordSchedule({
          saved: item,
          actor: 'othrys',
          now,
          change: {
            t: 'schedule.run',
            run: {
              id: RUN,
              scheduleId: id,
              dueAt: '2027-01-01T01:00:00.000Z',
              recordedAt: '2027-01-01T01:00:00.000Z',
              late: false,
              status: 'pending',
              generation: schedule.generation,
              request: {
                ...schedule,
                titanId: 'removed-titan',
              },
            },
          },
        })
      },
    })
    expect(await latest({ id })).toMatchObject({
      id: RUN,
      status: 'failed',
      detail: expect.any(String),
    })
    advance({ at: '2027-01-01T02:00:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({
      status: 'due',
      dueAt: '2027-01-01T02:00:00.000Z',
    })
  },
)

test(
  'a run log that cannot be read holds back no other schedule',
  async () => {
    const titan = await app.titan()
    const broken = randomUUID()
    const healthy = randomUUID()

    for (const id of [
      broken,
      healthy,
    ]) {
      await save({
        titan,
        id,
        when: {
          kind: 'once',
          at: id === broken ? '2027-01-01T09:00:00.000Z' : '2027-01-01T01:00:00.000Z',
        },
      })
    }

    recordSchedule({
      saved: saved({ id: broken }),
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.run',
        run: {
          id: RUN,
          scheduleId: broken,
          dueAt: CLOCK_AT,
          recordedAt: CLOCK_AT,
          late: false,
          status: 'failed',
          detail: 'No account was free',
        },
      },
    })
    writeFileSync(
      join(
        saved({ id: broken }).folder,
        'runs',
        `2027-01-01-0000--${RUN}`,
        'run.log',
      ),
      '{"n":1,"v":999,"t":"later","at":"2027-01-01T00:00:00.000Z","by":"daemon","id":"later"}\n',
    )
    advance({ at: '2027-01-01T01:00:00.000Z' })
    expect(await latest({ id: healthy })).toMatchObject({ status: 'due' })
    expect(saved({ id: broken }).runs[0]).not.toHaveProperty('noticeQueued')
  },
)

test(
  'schedules due at the same moment all run while one of their starts hangs',
  async () => {
    const titan = await app.titan()
    const at = '2027-01-01T01:00:00.000Z'
    const ids = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ]

    for (const id of ids) {
      await save({
        titan,
        id,
        when: {
          kind: 'once',
          at,
        },
        action: {
          kind: 'worker',
          instructions: 'Read the guide',
          level: 'simple',
        },
      })
    }

    const hanging = Promise.withResolvers<void>()
    const statuses = () => ids.map(id => saved({ id }).runs.at(-1)?.status)
    let whileHanging: ReturnType<typeof statuses> = []
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        now = Date.parse(at)
        date.set({ at })
        const scheduled = createScheduleClock({
          titanId: titan.id,
          now: () => now,
          changed: () => {},
          closed: () => false,
          startWorker: async ({ schedule }) => {
            if (schedule.id === ids[0]) {
              await hanging.promise
            }
          },
        })
        await scheduled.check()
        await until({
          what: 'the other two workers to start',
          check: () => statuses().filter(status => status === 'started').length === 2,
        })
        whileHanging = statuses()
        hanging.resolve()
        await scheduled.running()
      },
    })
    expect(whileHanging).toEqual([
      'pending',
      'started',
      'started',
    ])
    expect(statuses()).toEqual([
      'started',
      'started',
      'started',
    ])
  },
)

test(
  'worker runs reuse their recorded task after an uncertain start and skip overlap and owner waits',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    const held = app.claude.plan({
      match: ({ text }) => text.includes('Read the clock guide'),
      hold: true,
    })
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: CLOCK_AT,
        hours: 1,
      },
      action: {
        kind: 'worker',
        instructions: 'Read the clock guide',
        level: 'simple',
      },
    })
    onTestFinished(held.release)
    const first = await latest({ id })
    expect(first).toMatchObject({
      status: 'started',
      taskId: expect.any(String),
    })
    const task = loadTitan({ titanId: titan.id }).state.cards[first.taskId!]!
    const details = await titan.owner({
      args: [
        'card',
        task.id,
        '--full',
      ],
    })
    expect(details.notes.context).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: `schedule:${id}:${first.id}`,
        text: expect.stringContaining(`schedule=${id}`),
      }),
    ]))
    held.release()
    await until({
      what: 'the scheduled worker to finish its turn',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
    })
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const item = saved({ id })
        appendLog({
          path: join(
            item.folder,
            'schedule.log',
          ),
          after: item.position,
          entries: [
            {
              t: 'schedule.run',
              run: {
                ...first,
                status: 'pending',
              },
              by: 'daemon',
              at: first.recordedAt,
              id: randomUUID(),
            },
          ],
        })
      },
    })
    const recovered = await latest({ id })
    expect(recovered.id).toBe(first.id)
    expect(recovered.taskId).toBe(task.id)
    expect(Object.values(loadTitan({ titanId: titan.id }).state.cards).filter(card => card.key === `schedule:${first.id}`)).toHaveLength(1)
    advance({ at: '2027-01-01T01:00:00.000Z' })
    const overlap = await latest({
      id,
      count: 2,
    })
    expect(overlap).toMatchObject({
      status: 'skipped',
      detail: 'Previous run is still working',
    })
    expect(overlap).not.toHaveProperty('taskId')
    await workerLine({
      titan,
      key: task.key,
      line: 'needs-you: Which guide should I read?',
    })
    advance({ at: '2027-01-01T02:00:00.000Z' })
    const ownerWait = await latest({
      id,
      count: 3,
    })
    expect(ownerWait).toMatchObject({
      status: 'skipped',
      detail: 'Previous run still needs you',
    })
    expect(ownerWait).not.toHaveProperty('taskId')
    await save({
      titan,
      id,
      when: saved({ id }).schedule!.when,
      action: {
        kind: 'reminder',
        text: 'The worker can keep going',
      },
    })
    advance({ at: '2027-01-01T03:00:00.000Z' })
    expect(await latest({
      id,
      count: 4,
    })).toMatchObject({ status: 'due' })
    expect(saved({ id }).activeRun?.taskId).toBe(task.id)
  },
)

test(
  'daily and weekday runs follow local time through clock gaps, repeats and travel',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-03-14T06:59:00.000Z' })
    const titan = await app.titan()
    const spring = randomUUID()
    await save({
      titan,
      id: spring,
      when: {
        kind: 'daily',
        firstDate: '2027-03-14',
        time: '02:30',
      },
    })
    expect(saved({ id: spring }).runs).toHaveLength(0)
    advance({ at: '2027-03-14T07:00:00.000Z' })
    expect(await latest({ id: spring })).toMatchObject({
      dueAt: '2027-03-14T07:00:00.000Z',
      localDate: '2027-03-14',
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        spring,
        '--delete',
      ],
    })
    advance({ at: '2027-11-07T05:29:00.000Z' })
    const fall = randomUUID()
    await save({
      titan,
      id: fall,
      when: {
        kind: 'daily',
        firstDate: '2027-11-07',
        time: '01:30',
      },
    })
    advance({ at: '2027-11-07T05:30:00.000Z' })
    expect(await latest({ id: fall })).toMatchObject({ dueAt: '2027-11-07T05:30:00.000Z' })
    advance({ at: '2027-11-07T06:30:00.000Z' })
    await app.restart({ restored: titan })
    expect(saved({ id: fall }).runs).toHaveLength(1)
    await titan.owner({
      args: [
        'schedule',
        '--id',
        fall,
        '--delete',
      ],
    })
    const weekdays = randomUUID()
    await save({
      titan,
      id: weekdays,
      when: {
        kind: 'weekdays',
        firstDate: '2027-11-08',
        time: '09:00',
        days: [
          1,
          3,
          5,
        ],
      },
    })
    vi.stubEnv(
      'TZ',
      'Europe/Paris',
    )
    advance({ at: '2027-11-08T08:00:00.000Z' })
    expect(await latest({ id: weekdays })).toMatchObject({
      dueAt: '2027-11-08T08:00:00.000Z',
      localDate: '2027-11-08',
    })
    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        weekdays,
      ],
    })).toMatchObject({ timezone: 'Europe/Paris' })
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-11-08T14:00:00.000Z' })
    await app.restart({ restored: titan })
    expect(saved({ id: weekdays }).runs).toHaveLength(1)
    advance({ at: '2027-11-10T14:00:00.000Z' })
    expect(await latest({
      id: weekdays,
      count: 2,
    })).toMatchObject({
      dueAt: '2027-11-10T14:00:00.000Z',
      localDate: '2027-11-10',
    })
  },
)

test(
  'a schedule with further days and times runs each of them once, two on one day and across a restart',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-01-04T13:00:00.000Z' })
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'weekdays',
        firstDate: '2027-01-04',
        time: '09:00',
        days: [
          1,
          2,
        ],
        also: [
          {
            days: [1],
            time: '17:00',
          },
          {
            days: [6],
            time: '11:00',
          },
        ],
      },
    })
    const moments = [
      '2027-01-04T14:00:00.000Z',
      '2027-01-04T22:00:00.000Z',
      '2027-01-05T14:00:00.000Z',
      '2027-01-09T16:00:00.000Z',
      '2027-01-11T14:00:00.000Z',
    ]

    for (const [
      index,
      at,
    ] of moments.entries()) {
      const { nextRun } = await titan.owner({
        args: [
          'schedule',
          '--id',
          id,
        ],
      })
      expect(nextRun).toBe(at)
      advance({ at })
      expect(await latest({
        id,
        count: index + 1,
      })).toMatchObject({
        dueAt: at,
        late: false,
      })

      if (index === 0) {
        await app.restart({ restored: titan })
      }
    }
  },
)

test(
  'a day in hours or more is refused for a new time, while an entry saved with more keeps running and can be edited',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    const interval = ({ hours }: { hours: number }) => ({
      kind: 'interval',
      firstAt: '2027-01-01T01:00:00.000Z',
      hours,
    })
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          title: 'Too rare',
          enabled: true,
          when: interval({ hours: 24 }),
          action: {
            kind: 'reminder',
            text: 'Read',
          },
        }),
      ],
    })).toMatchObject({ error: expect.stringContaining('23 hours') })
    await save({
      titan,
      id,
      when: interval({ hours: 23 }),
    })
    recordSchedule({
      saved: saved({ id }),
      actor: 'cli',
      now,
      change: {
        t: 'schedule.saved',
        schedule: {
          ...saved({ id }).schedule!,
          when: interval({ hours: 200 }) as Schedule['when'],
        },
      },
    })
    await save({
      titan,
      id,
      title: 'Renamed',
      when: interval({ hours: 200 }),
    })
    expect(saved({ id }).schedule).toMatchObject({
      title: 'Renamed',
      when: { hours: 200 },
    })
    advance({ at: '2027-01-01T01:00:00.000Z' })
    expect(await latest({ id })).toMatchObject({ status: 'due' })
  },
)

const saveWith24Hours = async ({
  titan,
  id,
  firstAt,
  activeFrom,
  ranAt,
}: {
  titan: Titan
  id: string
  firstAt: string
  activeFrom: string
  ranAt?: string
}) => {
  await save({
    titan,
    id,
    when: {
      kind: 'interval',
      firstAt,
      hours: 23,
    },
  })

  if (ranAt) {
    recordSchedule({
      saved: saved({ id }),
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.run',
        run: {
          id: randomUUID(),
          scheduleId: id,
          generation: saved({ id }).schedule!.generation,
          dueAt: ranAt,
          recordedAt: ranAt,
          late: false,
          status: 'due',
        },
      },
    })
  }

  recordSchedule({
    saved: saved({ id }),
    actor: 'cli',
    now,
    change: {
      t: 'schedule.saved',
      schedule: {
        ...saved({ id }).schedule!,
        activeFrom,
        when: {
          kind: 'interval',
          firstAt,
          hours: 24,
        },
      },
    },
  })
}

test(
  'an entry saved with 24 hours runs every day at the time it last ran, neither twice nor a day less, and stays so when renamed',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-01-02T04:00:00.000Z' })
    const titan = await app.titan()
    const id = randomUUID()
    await saveWith24Hours({
      titan,
      id,
      firstAt: '2026-07-01T04:30:00.000Z',
      activeFrom: '2026-07-01T04:00:00.000Z',
      ranAt: '2027-01-02T04:30:00.000Z',
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--change',
        JSON.stringify({ title: 'Renamed' }),
      ],
    })
    expect(saved({ id }).schedule).toMatchObject({
      title: 'Renamed',
      when: {
        kind: 'daily',
        time: '23:30',
      },
    })
    advance({ at: '2027-01-02T05:30:00.000Z' })
    advance({ at: '2027-01-03T04:30:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({
      dueAt: '2027-01-03T04:30:00.000Z',
      status: 'due',
    })
  },
)

test(
  'an entry saved with 24 hours that came due within a minute of its start while Othrys was stopped still runs once',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    const firstAt = '2027-01-01T01:23:45.000Z'
    await saveWith24Hours({
      titan,
      id,
      firstAt,
      activeFrom: firstAt,
    })
    advance({ at: '2027-01-01T05:00:00.000Z' })
    expect(await latest({ id })).toMatchObject({
      status: 'due',
      late: true,
    })
  },
)

test(
  'a span of days names what ran, also of a deleted schedule, and what can still run, and nothing outside it',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-01-04T13:00:00.000Z' })
    const titan = await app.titan()
    const daily = randomUUID()
    const gone = randomUUID()
    const off = randomUUID()
    const lost = randomUUID()

    for (const id of [
      daily,
      gone,
    ]) {
      await save({
        titan,
        id,
        when: {
          kind: 'daily',
          firstDate: '2027-01-04',
          time: '09:00',
        },
      })
    }

    await save({
      titan,
      id: off,
      enabled: false,
      when: {
        kind: 'daily',
        firstDate: '2027-01-04',
        time: '09:00',
      },
    })
    advance({ at: '2027-01-04T14:00:00.000Z' })
    await latest({ id: daily })
    await latest({ id: gone })
    await save({
      titan,
      id: lost,
      when: {
        kind: 'daily',
        firstDate: '2027-01-05',
        time: '09:00',
      },
    })
    recordSchedule({
      saved: saved({ id: lost }),
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.saved',
        schedule: {
          ...saved({ id: lost }).schedule!,
          titanId: 'removed-titan',
        },
      },
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        gone,
        '--delete',
      ],
    })
    const { calendar } = await titan.owner({
      args: [
        'schedule',
        '--from',
        '2027-01-04',
        '--days',
        '3',
      ],
    })
    const own: string[] = [
      daily,
      gone,
      off,
      lost,
    ]
    const shown = calendar.filter((item: ScheduleCalendar[number]) => own.includes(item.entry.id))
      .map((item: ScheduleCalendar[number]) => ({
        id: item.entry.id,
        deleted: item.deleted,
        runs: item.runs.map(({
          at,
          run,
        }) => [
          at,
          run?.status ?? 'expected',
        ]),
      }))
    expect(shown).toHaveLength(2)
    expect(shown).toEqual(expect.arrayContaining([
      {
        id: daily,
        deleted: false,
        runs: [
          [
            '2027-01-04T14:00:00.000Z',
            'due',
          ],
          [
            '2027-01-05T14:00:00.000Z',
            'expected',
          ],
          [
            '2027-01-06T14:00:00.000Z',
            'expected',
          ],
        ],
      },
      {
        id: gone,
        deleted: true,
        runs: [
          [
            '2027-01-04T14:00:00.000Z',
            'due',
          ],
        ],
      },
    ]))

    for (const args of [
      [
        '--from',
        'monday',
      ],
      [
        '--from',
        '2027-01-04',
        '--days',
        '43',
      ],
      [
        '--days',
        '3',
      ],
      [
        '--from',
        '2027-01-04',
        '--deleted',
      ],
      [
        '--from',
        '2027-01-04',
        '--id',
        daily,
        '--delete',
      ],
    ]) {
      expect(await titan.ownerRefused({
        args: [
          'schedule',
          ...args,
        ],
      })).toMatchObject({ code: 'VALIDATION_ERROR' })
    }
  },
)

test(
  'the plain list names each schedule, its times and its next run, and a change answers with that schedule alone',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-01-04T13:00:00.000Z' })
    const titan = await app.titan()
    const id = randomUUID()
    const list = () => titan.owner({ args: ['schedule'] })
    expect(await list()).toMatchObject({ list: 'none: no schedules' })
    const receipt = await save({
      titan,
      id,
      title: 'Update the packages',
      when: {
        kind: 'weekdays',
        firstDate: '2027-01-04',
        time: '09:00',
        days: [
          1,
          4,
        ],
        also: [
          {
            days: [6],
            time: '11:00',
          },
        ],
      },
    })
    expect(receipt).toMatchObject({
      id,
      nextRun: '2027-01-04T14:00:00.000Z',
    })
    expect(receipt).not.toHaveProperty('schedules')
    const row = {
      title: 'Update the packages',
      when: 'Mon, Thu at 09:00; Sat at 11:00',
      id,
    }
    expect((await list()).list).toEqual([
      {
        ...row,
        next: '2027-01-04 09:00',
      },
    ])
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'off',
      ],
    })
    expect((await list()).list).toEqual([
      {
        ...row,
        next: 'off',
      },
    ])
  },
)

test(
  'every bell saved on a card by an older version becomes one message to its Titan with its own time and rhythm, also when one of them cannot move',
  async () => {
    const titan = await app.titan()
    const stuck = {
      key: 'stuck',
      at: '2027-01-01T02:00:00.000Z',
      repeat: {
        everyMs: Number.MAX_SAFE_INTEGER,
        until: 'task-done' as const,
      },
    }
    const bells = [
      {
        key: 'invoice',
        at: '2027-01-01T02:00:00.000Z',
        when: {
          kind: 'once',
          at: '2027-01-01T02:00:00.000Z',
        },
      },
      {
        key: 'overdue',
        at: '2026-12-30T00:00:00.000Z',
        when: {
          kind: 'once',
          at: '2026-12-30T00:00:00.000Z',
        },
      },
      {
        key: 'week',
        at: '2026-12-29T12:00:00.000Z',
        repeat: {
          everyMs: 7 * 24 * HOUR,
          until: 'worker-started' as const,
        },
        when: {
          kind: 'interval',
          firstAt: '2026-12-29T12:00:00.000Z',
          hours: 168,
        },
      },
      {
        key: 'garden',
        at: '2027-01-01T03:00:00.000Z',
        repeat: {
          everyMs: 4 * HOUR,
          until: 'task-done' as const,
        },
        when: {
          kind: 'interval',
          firstAt: '2027-01-01T03:00:00.000Z',
          hours: 4,
        },
      },
    ]

    const all = [
      stuck,
      ...bells,
    ]

    for (const { key } of all) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          `Look after the ${key}`,
        ],
      })
    }

    const cards = await Promise.all(all.map(({ key }) => titan.task({ key })))
    let older: TitanState
    await app.restart({
      restored: titan,
      whileStopped: () => withWriter({
        titanId: titan.id,
        fn: ({ writer }) => {
          for (const [
            index,
            {
              key,
              at,
              repeat,
            },
          ] of all.entries()) {
            applyDecision({
              writer,
              decision: titanEvent({
                state: writer.state,
                cardId: cards[index]!.id,
                meta: {
                  id: `bell-${key}`,
                  at: '2026-12-29T00:00:00.000Z',
                  actor: 'web',
                },
                change: {
                  type: 'task.reminder',
                  data: {
                    before: null,
                    after: at,
                    repeat,
                  },
                },
              }),
            })
          }

          older = structuredClone(writer.state)
        },
      }),
    })
    const moved = () => readSchedules().filter(({ schedule }) => schedule?.titanId === titan.id)
    const rung = () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
      .filter(card => card.reminder)
    await until({
      what: 'every bell but the stuck one to have moved',
      check: () => moved().length === bells.length && rung().length === 1,
    })
    expect(rung()[0]?.key).toBe('stuck')

    for (const {
      key,
      when,
    } of bells) {
      const schedule = moved().find(({ schedule }) => schedule?.title === `Look after the ${key}`)?.schedule
      expect(schedule).toMatchObject({
        enabled: true,
        when,
        action: {
          kind: 'reminder',
          text: expect.stringContaining(`Look after the ${key}`),
        },
      })
    }

    const idOf = ({ key }: { key: string }) => moved()
      .find(({ schedule }) => schedule?.title === `Look after the ${key}`)!.id

    for (const key of [
      'overdue',
      'week',
    ]) {
      expect(await latest({ id: idOf({ key }) })).toMatchObject({
        status: 'due',
        late: true,
      })
    }

    const garden = idOf({ key: 'garden' })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        garden,
        '--delete',
      ],
    })
    await moveSavedBells({
      titanId: titan.id,
      state: older!,
      now: Date.parse('2027-01-01T00:00:00.000Z'),
    })
    expect(moved()).toHaveLength(bells.length - 1)
    await app.restart({ restored: titan })
    expect(moved()).toHaveLength(bells.length - 1)
    advance({ at: '2027-01-01T02:00:00.000Z' })
    expect(await latest({ id: idOf({ key: 'invoice' }) })).toMatchObject({
      status: 'due',
      late: false,
    })
  },
)

test(
  'a bell that already rang reads from an old log as before and becomes no schedule',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'rang',
        '--title',
        'Look after the rest',
      ],
    })
    const { id } = await titan.task({ key: 'rang' })
    const at = '2026-12-29T00:00:00.000Z'
    const changes = [
      {
        id: 'bell-rang',
        change: {
          type: 'task.reminder',
          data: {
            before: null,
            after: at,
          },
        },
      },
      {
        id: 'bell-rang-due',
        change: {
          type: 'task.reminder-due',
          data: {
            reminder: 'bell-rang',
            grouped: true,
            message: {
              action: 'send',
              text: 'Reminder due',
              titan: titan.id,
            },
          },
        },
      },
    ] as const
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => {
            for (const {
              id: event,
              change,
            } of changes) {
              applyDecision({
                writer,
                decision: titanEvent({
                  state: writer.state,
                  cardId: id,
                  meta: {
                    id: event,
                    at,
                    actor: 'othrys',
                  },
                  change,
                }),
              })
            }
          },
        })
        const folder = join(
          othrysHome(),
          'titans',
          titan.id,
        )
        const states = readdirSync(
          folder,
          {
            recursive: true,
            encoding: 'utf8',
          },
        ).filter(path => basename(path) === 'state.json')
        expect(states.length).toBeGreaterThan(0)

        for (const path of states) {
          rmSync(join(
            folder,
            path,
          ))
        }
      },
    })
    const { state } = loadTitan({ titanId: titan.id })
    await moveSavedBells({
      titanId: titan.id,
      state,
      now: Date.parse(CLOCK_AT),
    })
    expect(state.cards[id]!.reminder).toEqual({
      id: 'bell-rang',
      at,
      dueAt: at,
      dueEvent: 'bell-rang-due',
    })
    expect(readSchedules().some(({ schedule }) => schedule?.titanId === titan.id)).toBe(false)
  },
)

test(
  'a schedule of one Titan cannot be read, switched or deleted from another',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      enabled: false,
      when: {
        kind: 'once',
        at: CLOCK_AT,
      },
    })

    for (const extra of [
      [],
      ['--delete'],
      [
        '--enabled',
        'on',
      ],
    ]) {
      expect(await other.ownerRefused({
        args: [
          'schedule',
          '--id',
          id,
          ...extra,
        ],
      })).toMatchObject({ code: 'NOT_FOUND' })
    }

    expect(saved({ id }).schedule?.enabled).toBe(false)
  },
)

test(
  'saving a deleted schedule again revives its one folder and keeps its history',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = randomUUID()
    const when = {
      kind: 'interval',
      firstAt: CLOCK_AT,
      hours: 1,
    }
    await save({
      titan,
      id,
      enabled: false,
      when,
    })
    const item = saved({ id })
    const run = {
      id: randomUUID(),
      scheduleId: id,
      dueAt: CLOCK_AT,
      recordedAt: CLOCK_AT,
      late: false,
      status: 'due',
      notification: 'queued',
    }
    appendLog({
      path: join(
        item.folder,
        'schedule.log',
      ),
      after: item.position,
      entries: [
        {
          t: 'schedule.run',
          run,
          by: 'daemon',
          at: CLOCK_AT,
          id: randomUUID(),
        },
      ],
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
    expect(readSchedules().some(schedule => schedule.id === id)).toBe(false)
    expect(await other.ownerRefused({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          title: 'Taken',
          enabled: false,
          when,
          action: {
            kind: 'reminder',
            text: 'Read',
          },
        }),
      ],
    })).toMatchObject({ code: 'NOT_FOUND' })
    advance({ at: '2027-01-02T00:00:00.000Z' })
    await save({
      titan,
      id,
      enabled: false,
      when,
    })
    const folders = readdirSync(join(
      othrysHome(),
      'schedules',
    )).filter(name => name.endsWith(id))
    expect(folders).toHaveLength(1)
    const revived = saved({ id })
    expect(revived.folder.endsWith(folders[0]!)).toBe(true)
    expect(revived.runs.map(item => item.id)).toEqual([run.id])
    expect(readFileSync(
      join(
        revived.folder,
        'schedule.log',
      ),
      'utf8',
    ).trim()
      .split('\n')).toHaveLength(4)
  },
)

test(
  'a scheduled worker refused by its account waits on the same task and blocks overlap',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    const refusal = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Read after the account resets'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2099-01-01T21:00:00Z') / 1000,
      },
    })
    onTestFinished(refusal.release)
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: CLOCK_AT,
        hours: 1,
      },
      action: {
        kind: 'worker',
        instructions: 'Read after the account resets',
        level: 'simple',
      },
    })
    const first = await latest({ id })
    expect(first.status).toBe('started')
    await until({
      what: 'the refused scheduled task to wait on its account',
      check: () => {
        const { state } = loadTitan({ titanId: titan.id })

        return state.accountWaits?.['claude:test'] && state.cards[first.taskId!]?.interruptedWork
      },
    })
    advance({ at: '2027-01-01T01:00:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({ status: 'skipped' })
    expect(saved({ id }).activeRun?.taskId).toBe(first.taskId)
  },
)

test(
  'each run has a folder with its instructions, the journal keeps a short line and schedule.json reads as a file',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    const instructions = 'Read the folder guide and list what is missing'
    await save({
      titan,
      id,
      title: 'Check the folder guide',
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 23,
      },
      action: {
        kind: 'worker',
        instructions,
        level: 'simple',
      },
    })
    advance({ at: '2027-01-01T01:00:00.000Z' })
    const run = await latest({ id })
    const { folder } = saved({ id })
    const lines = ({ path }: { path: string }) => readFileSync(
      join(
        folder,
        path,
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
    const history = lines({ path: `runs/2027-01-01-0100--${run.id}/run.log` })
    expect(history.map(line => line.run.status)).toEqual([
      'pending',
      'started',
    ])
    expect(history[0].run.request.action.instructions).toBe(instructions)
    expect(history[1].run).not.toHaveProperty('request')
    expect(history[1].run.taskId).toBe(run.taskId)
    const journal = lines({ path: 'schedule.log' }).filter(line => line.t === 'schedule.run')
    expect(journal.map(line => line.run.status)).toEqual([
      'pending',
      'started',
    ])
    expect(JSON.stringify(journal)).not.toContain(instructions)
    const text = readFileSync(
      join(
        folder,
        'schedule.json',
      ),
      'utf8',
    )
    const file = JSON.parse(text)
    expect(text.split('\n')[1]).toBe('  "title": "Check the folder guide",')
    expect(Object.keys(file).at(-1)).toBe('technical')
    expect(file).toMatchObject({
      nextRun: '2027-01-02T00:00:00.000Z',
      action: { instructions },
      runs: [
        {
          id: run.id,
          status: 'started',
          taskId: run.taskId,
        },
      ],
    })
  },
)

test.for([
  { place: 'its run folder' },
  { place: 'a journal from before run folders' },
])(
  'a run that waited across a restart keeps the instructions from $place, not later ones',
  async ({ place }) => {
    const titan = await app.titan()
    const id = randomUUID()
    const runId = randomUUID()
    const first = 'Read the first edition'
    await titan.owner({ args: ['pause'] })
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 23,
      },
      action: {
        kind: 'worker',
        instructions: first,
        level: 'simple',
      },
    })
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const item = saved({ id })
        const schedule = item.schedule!
        const run = {
          id: runId,
          scheduleId: id,
          dueAt: '2027-01-01T01:00:00.000Z',
          recordedAt: '2027-01-01T01:00:00.000Z',
          late: false,
          status: 'pending' as const,
          taskId: `task-${randomUUID()}`,
          request: schedule,
          generation: schedule.generation,
        }
        now = Date.parse(run.dueAt)
        date.set({ at: run.dueAt })

        if (place === 'its run folder') {
          recordSchedule({
            saved: item,
            actor: 'othrys',
            now,
            change: {
              t: 'schedule.run',
              run,
            },
          })
        } else {
          appendLog({
            path: join(
              item.folder,
              'schedule.log',
            ),
            after: item.position,
            entries: [
              {
                t: 'schedule.run',
                run,
                by: 'daemon',
                at: run.recordedAt,
                id: randomUUID(),
              },
            ],
          })
        }

        recordSchedule({
          saved: saved({ id }),
          actor: 'cli',
          now,
          change: {
            t: 'schedule.saved',
            schedule: {
              ...schedule,
              action: {
                kind: 'worker',
                instructions: 'Read the second edition',
                level: 'simple',
              },
            },
          },
        })
      },
    })
    await titan.owner({ args: ['resume'] })
    const run = await latest({ id })
    expect(run.id).toBe(runId)
    const card = loadTitan({ titanId: titan.id }).state.cards[run.taskId!]!
    expect(card.brief).toBe(first)
  },
)

test(
  'pending worker runs use the task pause and make no start attempts until Resume',
  async () => {
    const titan = await app.titan()
    const runId = randomUUID()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'clock-paused',
        '--event-id',
        `schedule:${runId}:create`,
        '--title',
        'Paused scheduled work',
        '--folder',
        titan.folder({ name: 'clock-paused' }),
      ],
    })
    const task = await titan.task({ key: 'clock-paused' })
    await titan.owner({
      args: [
        'pause',
        '--task',
        task.id,
      ],
    })
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 1,
      },
      action: {
        kind: 'worker',
        instructions: 'Resume the scheduled work',
        level: 'simple',
      },
    })
    let attempts = 0
    const counts: number[] = []
    const deadlines: (number | undefined)[] = []
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const item = saved({ id })
        recordSchedule({
          saved: item,
          actor: 'othrys',
          now,
          change: {
            t: 'schedule.run',
            run: {
              id: runId,
              scheduleId: id,
              dueAt: CLOCK_AT,
              recordedAt: CLOCK_AT,
              late: false,
              status: 'pending',
              taskId: task.id,
              request: item.schedule,
              generation: item.schedule!.generation,
            },
          },
        })
        const pendingClock = createScheduleClock({
          titanId: titan.id,
          now: () => now,
          changed: () => {},
          closed: () => false,
          startWorker: async ({
            schedule,
            run,
          }) => {
            attempts++
            await startScheduledWorker({
              schedule,
              run,
            })
          },
        })

        for (let i = 0; i < 5; i++) {
          await pendingClock.check()
          await pendingClock.running()
          counts.push(attempts)
          deadlines.push(pendingClock.deadline())
        }

        const held = saved({ id })
        recordSchedule({
          saved: held,
          actor: 'othrys',
          now,
          change: {
            t: 'schedule.saved',
            schedule: {
              ...held.schedule!,
              enabled: false,
            },
          },
        })
      },
    })
    expect(counts).toEqual([
      0,
      0,
      0,
      0,
      0,
    ])
    expect(deadlines).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(saved({ id }).runs[0]?.status).toBe('pending')
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'on',
      ],
    })
    await titan.owner({
      args: [
        'resume',
        '--task',
        task.id,
      ],
    })
    expect(await latest({ id })).toMatchObject({
      status: 'started',
      taskId: task.id,
    })
    const tasks = Object.values(loadTitan({ titanId: titan.id }).state.cards)
    expect(tasks.filter(card => card.id === task.id)).toHaveLength(1)
  },
)

test(
  'activation and changed times exclude past occurrences while ordinary edits preserve the start moment',
  async () => {
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    advance({ at: '2027-01-01T08:00:00.000Z' })
    const titan = await app.titan()
    const off = randomUUID()
    const interval = randomUUID()
    const weekdays = randomUUID()
    const edited = randomUUID()
    const daily = {
      kind: 'daily',
      firstDate: '2027-01-01',
      time: '09:00',
    }
    await save({
      titan,
      id: off,
      when: daily,
      enabled: false,
    })
    await save({
      titan,
      id: interval,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T09:00:00.000Z',
        hours: 1,
      },
      enabled: false,
    })
    await save({
      titan,
      id: weekdays,
      when: {
        kind: 'weekdays',
        firstDate: '2027-01-01',
        time: '09:00',
        days: [
          5,
          6,
        ],
      },
      enabled: false,
    })
    await save({
      titan,
      id: edited,
      when: {
        ...daily,
        time: '18:00',
      },
    })
    advance({ at: '2027-01-01T15:30:00.000Z' })

    for (const id of [
      off,
      interval,
      weekdays,
    ]) {
      await titan.owner({
        args: [
          'schedule',
          '--id',
          id,
          '--enabled',
          'on',
        ],
      })
    }

    await save({
      titan,
      id: edited,
      when: daily,
    })
    const created = randomUUID()
    await save({
      titan,
      id: created,
      when: daily,
    })

    for (const id of [
      off,
      weekdays,
      edited,
      created,
    ]) {
      expect(saved({ id }).runs).toHaveLength(0)
      expect(await titan.owner({
        args: [
          'schedule',
          '--id',
          id,
        ],
      })).toMatchObject({ nextRun: '2027-01-02T09:00:00.000Z' })
    }

    expect(await titan.owner({
      args: [
        'schedule',
        '--id',
        interval,
      ],
    })).toMatchObject({ nextRun: '2027-01-01T16:00:00.000Z' })
    const activeFrom = saved({ id: edited }).schedule!.activeFrom
    await save({
      titan,
      id: edited,
      title: 'A changed title and action',
      when: daily,
      action: {
        kind: 'worker',
        instructions: 'Read this new guide',
        level: 'simple',
      },
    })
    expect(saved({ id: edited }).schedule!.activeFrom).toBe(activeFrom)
    await save({
      titan,
      id: edited,
      when: daily,
    })
    expect(saved({ id: edited }).schedule!.activeFrom).toBe(activeFrom)
    await app.restart({
      restored: titan,
      whileStopped: () => advance({ at: '2027-01-02T10:00:00.000Z' }),
    })

    for (const id of [
      off,
      weekdays,
      edited,
      created,
    ]) {
      expect(await latest({ id })).toMatchObject({
        status: 'due',
        late: true,
        dueAt: '2027-01-02T09:00:00.000Z',
      })
    }

    const once = randomUUID()
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        once,
        '--save',
        JSON.stringify({
          title: 'Past',
          enabled: true,
          when: {
            kind: 'once',
            at: '2027-01-01T09:00:00.000Z',
          },
          action: {
            kind: 'reminder',
            text: 'Past',
          },
        }),
      ],
    })).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('future'),
    })
    expect(readSchedules().some(item => item.id === once)).toBe(false)
    await save({
      titan,
      id: once,
      enabled: false,
      when: {
        kind: 'once',
        at: '2027-01-02T11:00:00.000Z',
      },
    })
    advance({ at: '2027-01-02T12:00:00.000Z' })
    const enabled = await titan.owner({
      args: [
        'schedule',
        '--id',
        once,
        '--enabled',
        'on',
      ],
    })
    expect(enabled.nextRun).toBeUndefined()
    expect(saved({ id: once }).runs).toHaveLength(0)
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        once,
        '--save',
        JSON.stringify({
          ...saved({ id: once }).schedule,
          title: 'Still a past one-time date',
        }),
      ],
    })).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('future'),
    })
  },
)

test(
  'messages to a Titan are queued during Titan and project pauses while scheduled workers wait',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'clock-project-pause' })
    const { project } = await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--project',
        project.name,
      ],
    })
    await titan.owner({ args: ['pause'] })
    const reminder = randomUUID()
    const worker = randomUUID()
    const when = {
      kind: 'once',
      at: '2027-01-01T00:05:00.000Z',
    }
    await save({
      titan,
      id: reminder,
      when,
    })
    await save({
      titan,
      id: worker,
      when,
      action: {
        kind: 'worker',
        project: folder,
        instructions: 'Work after Resume',
        level: 'simple',
      },
    })
    advance({ at: '2027-01-01T00:05:00.000Z' })
    expect(await latest({ id: reminder })).toMatchObject({ status: 'due' })
    expect(messages({
      titan,
      schedule: reminder,
    })).toHaveLength(1)
    expect(saved({ id: worker }).runs).toHaveLength(0)
    await titan.owner({ args: ['resume'] })
    expect(saved({ id: worker }).runs).toHaveLength(0)
    await titan.owner({
      args: [
        'resume',
        '--project',
        project.name,
      ],
    })
    expect(await latest({ id: worker })).toMatchObject({ status: 'started' })
  },
)

test(
  'saving and moving require an existing Titan and attached project',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = randomUUID()
    const when = {
      kind: 'interval',
      firstAt: CLOCK_AT,
      hours: 1,
    }
    const definition = {
      title: 'Keep the references valid',
      enabled: false,
      when,
      action: {
        kind: 'worker',
        instructions: 'Read',
        project: 'Missing clock project',
      },
    }
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify(definition),
      ],
    })).toMatchObject({ code: 'NOT_FOUND' })
    expect(readSchedules().some(item => item.id === id)).toBe(false)
    const missingTitan = await operation({
      env: {
        ...process.env,
        OTHRYS_ACTOR: 'cli',
      },
      args: [
        'schedule',
        '--titan',
        'missing-clock-titan',
        '--id',
        id,
        '--save',
        JSON.stringify({
          ...definition,
          action: {
            kind: 'reminder',
            text: 'Read',
          },
        }),
      ],
    })
    expect(missingTitan.status).not.toBe(0)
    expect(readSchedules().some(item => item.id === id)).toBe(false)
    const folder = titan.folder({ name: 'clock-move-project' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await save({
      titan,
      id,
      enabled: false,
      when,
      action: {
        kind: 'worker',
        instructions: 'Read',
        project: folder,
      },
    })
    const before = saved({ id }).position

    for (const target of [
      'missing-clock-titan',
      other.id,
    ]) {
      expect(await titan.ownerRefused({
        args: [
          'schedule',
          '--id',
          id,
          '--move-to',
          target,
        ],
      })).toMatchObject({ code: 'NOT_FOUND' })
      expect(saved({ id }).position).toEqual(before)
      expect(saved({ id }).schedule!.titanId).toBe(titan.id)
    }

    await other.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--move-to',
        other.id,
      ],
    })
    expect(saved({ id }).schedule!.titanId).toBe(other.id)
  },
)

test(
  'a change keeps the fields it leaves out, may repeat a move, and is refused for a deleted or foreign schedule',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'once',
        at: CLOCK_AT,
      },
    })
    const change = ({ fields }: { fields: object }) => [
      'schedule',
      '--id',
      id,
      '--change',
      JSON.stringify(fields),
    ]
    const before = saved({ id }).schedule!
    await titan.owner({ args: change({ fields: { title: 'Another name' } }) })
    expect(saved({ id }).schedule).toEqual({
      ...before,
      title: 'Another name',
    })
    const moves = change({ fields: { titanId: other.id } })
    await titan.owner({ args: moves })
    const { position } = saved({ id })
    await titan.owner({ args: moves })
    expect(saved({ id }).position).toEqual(position)
    expect(saved({ id }).schedule?.titanId).toBe(other.id)
    expect(await titan.ownerRefused({
      args: change({
        fields: {
          titanId: other.id,
          title: 'Not mine to name',
        },
      }),
    })).toMatchObject({ code: 'NOT_FOUND' })
    await other.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--delete',
      ],
    })
    expect(await other.ownerRefused({
      args: change({ fields: { title: 'Too late' } }),
    })).toMatchObject({ code: 'NOT_FOUND' })
    expect(saved({ id })).toBeUndefined()
  },
)

test(
  'a transient PAUSED start refusal schedules a quiet retry instead of another immediate attempt',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 1,
      },
      action: {
        kind: 'worker',
        instructions: 'Try after the temporary start refusal',
        level: 'simple',
      },
    })
    let attempts = 0
    let deadline: number | undefined
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        advance({ at: '2027-01-01T01:00:00.000Z' })
        const pendingClock = createScheduleClock({
          titanId: titan.id,
          now: () => now,
          changed: () => {},
          closed: () => false,
          startWorker: async () => {
            attempts++

            throw new TitanError({
              code: 'PAUSED',
              message: 'A pause changed during start',
            })
          },
        })
        await pendingClock.check()
        await pendingClock.running()
        deadline = pendingClock.deadline()

        for (let i = 0; i < 5; i++) {
          await pendingClock.check()
          await pendingClock.running()
        }

        const held = saved({ id })
        recordSchedule({
          saved: held,
          actor: 'othrys',
          now,
          change: {
            t: 'schedule.saved',
            schedule: {
              ...held.schedule!,
              enabled: false,
            },
          },
        })
      },
    })
    expect(attempts).toBe(1)
    expect(deadline).toBe(now + 60_000)
    expect(saved({ id }).runs[0]?.status).toBe('pending')
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'on',
      ],
    })
    expect(await latest({ id })).toMatchObject({ status: 'started' })
  },
)

test(
  'switching on skips an older pending worker run without a task link and retains its record',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      enabled: false,
      action: {
        kind: 'worker',
        instructions: 'Work after reactivation',
        level: 'simple',
      },
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T01:00:00.000Z',
        hours: 1,
      },
    })
    const item = saved({ id })
    const reserved = `task-${randomUUID()}`
    recordSchedule({
      saved: item,
      actor: 'othrys',
      now,
      change: {
        t: 'schedule.run',
        run: {
          id: randomUUID(),
          scheduleId: id,
          dueAt: '2027-01-01T01:00:00.000Z',
          recordedAt: '2027-01-01T01:00:00.000Z',
          late: false,
          status: 'pending',
          taskId: reserved,
          generation: item.schedule!.generation,
          request: item.schedule,
        },
      },
    })
    advance({ at: '2027-01-01T02:30:00.000Z' })
    const before = saved({ id }).runs[0]!
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--enabled',
        'on',
      ],
    })
    expect(await latest({ id })).toMatchObject({
      id: before.id,
      status: 'skipped',
      detail: 'Schedule changed before the run started',
    })
    expect(saved({ id }).runs[0]).not.toHaveProperty('taskId')
    expect(loadTitan({ titanId: titan.id }).state.cards[reserved]).toBeUndefined()
    expect(readNotifications()?.notices[before.id]).toBeUndefined()
    advance({ at: '2027-01-01T03:00:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({
      status: 'started',
      dueAt: '2027-01-01T03:00:00.000Z',
    })
  },
)

test(
  'a preview resolves the computer wall clock, clock gaps and travel without saving, and rejects invalid dates or fractional hours',
  async () => {
    const titan = await app.titan()
    const preview = async ({
      kind = 'once',
      date,
      time,
      hours,
      days,
      refused = false,
    }: {
      kind?: string
      date: string
      time: string
      hours?: number
      days?: number[]
      refused?: boolean
    }) => titan[refused ? 'ownerRefused' : 'owner']({
      args: [
        'schedule',
        '--preview',
        JSON.stringify({
          kind,
          date,
          time,
          hours,
          days,
        }),
      ],
    })
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    expect(await preview({
      date: '2027-03-14',
      time: '02:30',
    })).toMatchObject({
      when: {
        kind: 'once',
        at: '2027-03-14T07:00:00.000Z',
      },
      timezone: 'America/New_York',
    })
    expect(await preview({
      date: '2027-11-07',
      time: '01:30',
    })).toMatchObject({ when: { at: '2027-11-07T05:30:00.000Z' } })
    expect(await preview({
      kind: 'daily',
      date: '2027-01-01',
      time: '09:00',
    })).toMatchObject({
      when: {
        kind: 'daily',
        firstDate: '2027-01-01',
        time: '09:00',
      },
      nextRun: '2027-01-01T14:00:00.000Z',
    })
    expect(await preview({
      kind: 'weekdays',
      date: '2027-01-01',
      time: '09:00',
      days: [6],
    })).toMatchObject({ nextRun: '2027-01-02T14:00:00.000Z' })
    expect(await preview({
      kind: 'interval',
      date: '2027-01-01',
      time: '09:00',
      hours: 4,
    })).toMatchObject({
      when: {
        kind: 'interval',
        firstAt: '2027-01-01T14:00:00.000Z',
        hours: 4,
      },
      nextRun: '2027-01-01T14:00:00.000Z',
    })
    vi.stubEnv(
      'TZ',
      'Asia/Tokyo',
    )
    expect(await preview({
      date: '2027-03-14',
      time: '02:30',
    })).toMatchObject({
      when: { at: '2027-03-13T17:30:00.000Z' },
      timezone: 'Asia/Tokyo',
    })
    expect(await preview({
      refused: true,
      date: '2027-02-30',
      time: '09:00',
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await preview({
      kind: 'interval',
      date: '2027-03-14',
      time: '09:00',
      hours: 1.5,
      refused: true,
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await preview({
      kind: 'weekdays',
      refused: true,
      date: '2027-03-14',
      time: '09:00',
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await preview({
      refused: true,
      date: '2020-01-01',
      time: '09:00',
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--preview',
        '{',
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await titan.ownerRefused({
      args: [
        'schedule',
        '--id',
        randomUUID(),
        '--preview',
        JSON.stringify({
          kind: 'daily',
          date: '2027-01-01',
          time: '09:00',
        }),
      ],
    })).toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(readSchedules().some(saved => saved.schedule?.titanId === titan.id)).toBe(false)
  },
)

test(
  'twenty schedules with fifty long-request runs keep page summaries below 128 KB and load history on demand',
  async () => {
    const titan = await app.titan()
    const instructions = 'Review the guide and report findings. '.repeat(128)
    const allRuns = []

    for (let index = 0; index < 20; index++) {
      const id = randomUUID()
      await save({
        titan,
        id,
        title: `Schedule ${index}`,
        enabled: false,
        when: {
          kind: 'interval',
          firstAt: CLOCK_AT,
          hours: 1,
        },
        action: {
          kind: 'worker',
          instructions,
        },
      })
      const item = saved({ id })
      const runs = Array.from(
        { length: 50 },
        (
          _,
          runIndex,
        ) => ({
          id: randomUUID(),
          scheduleId: id,
          dueAt: new Date(now + (index * 50 + runIndex) * HOUR).toISOString(),
          recordedAt: new Date(now + index * 50 + runIndex).toISOString(),
          late: false,
          status: 'skipped' as const,
          detail: 'Previous run is still working',
          request: item.schedule,
        }),
      )
      allRuns.push(...runs)
      appendLog({
        path: join(
          item.folder,
          'schedule.log',
        ),
        after: item.position,
        entries: runs.map(run => ({
          t: 'schedule.run',
          run,
          by: 'daemon',
          at: CLOCK_AT,
          id: randomUUID(),
        })),
      })
    }

    let snapshot: SchedulePage | undefined
    const page = await openPage({
      port: app.port(),
      titanId: titan.id,
      home: true,
      receive: ({ message }) => {
        if (message.type === 'home.snapshot') {
          snapshot = message.home.scopes[titan.id]?.schedules
        }
      },
    })
    onTestFinished(page.close)
    await until({
      what: 'schedule summaries in the initial page state',
      check: () => snapshot,
    })
    const state = snapshot!
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(128_000)
    expect(state.schedules).toHaveLength(20)
    expect(state.schedules.every(entry => entry.runs.length === 1)).toBe(true)
    expect(state.schedules.every(entry => entry.schedule?.action.kind === 'worker'
      && entry.schedule.action.instructions === instructions)).toBe(true)
    expect(state.recent.map(run => run.id)).toEqual(allRuns.slice(-5).reverse()
      .map(run => run.id))
    const summaries = [
      ...state.recent,
      ...state.schedules.flatMap(entry => entry.runs),
    ]
    expect(summaries.every(run => !Object.hasOwn(
      run,
      'request',
    ))).toBe(true)
    const first = state.schedules[0]!
    expect(first.before).toBe(first.runs[0]!.id)
    const older = await page.send({
      name: 'schedule',
      args: [
        '--id',
        first.id,
        '--before',
        first.before!,
      ],
    })
    expect(older.type).toBe('receipt')

    if (older.type !== 'receipt') {
      throw new Error('The history request was refused')
    }

    const history = older.runs as typeof summaries
    expect(history).toHaveLength(49)
    expect(history.every(run => !Object.hasOwn(
      run,
      'request',
    ))).toBe(true)
    expect(history[0]!.id).toBe(allRuns.filter(run => run.scheduleId === first.id).at(-2)!.id)
    expect(saved({ id: first.id }).runs[0]!.request?.action).toEqual({
      kind: 'worker',
      instructions,
    })
  },
)

test(
  'Recent picks the five latest recordedAt among all cached runs when the clock moved back',
  async () => {
    const titan = await app.titan()
    const id = randomUUID()
    await save({
      titan,
      id,
      enabled: false,
      when: {
        kind: 'interval',
        firstAt: CLOCK_AT,
        hours: 1,
      },
    })
    const item = saved({ id })
    const offsets = [
      10,
      1,
      2,
      3,
      4,
      5,
      6,
    ]
    const runs = offsets.map(offset => ({
      id: randomUUID(),
      scheduleId: id,
      dueAt: CLOCK_AT,
      recordedAt: new Date(now + offset * 1000).toISOString(),
      late: false,
      status: 'due' as const,
      notification: 'queued' as const,
    }))
    appendLog({
      path: join(
        item.folder,
        'schedule.log',
      ),
      after: item.position,
      entries: runs.map(run => ({
        t: 'schedule.run',
        run,
        by: 'daemon',
        at: CLOCK_AT,
        id: randomUUID(),
      })),
    })
    const receipt = await titan.owner({
      args: [
        'schedule',
        '--full',
      ],
    })
    expect(receipt.recent.map((run: { id: string }) => run.id)).toEqual([
      runs[0]!,
      runs[6]!,
      runs[5]!,
      runs[4]!,
      runs[3]!,
    ].map(run => run.id))
    expect(receipt.schedules[0].runs.map((run: { id: string }) => run.id)).toEqual([runs[6]!.id])
  },
)

test(
  'every three days keeps its first date and local time through sleep, restarts, clock changes and daylight saving',
  async () => {
    vi.stubEnv(
      'TZ',
      'America/New_York',
    )
    advance({ at: '2027-03-11T13:00:00.000Z' })
    const titan = await app.titan()
    const id = randomUUID()
    const when = {
      kind: 'every-days',
      firstDate: '2027-03-11',
      time: '09:00',
      days: 3,
    }
    await save({
      titan,
      id,
      when,
    })
    advance({ at: '2027-03-11T14:00:00.000Z' })
    expect(await latest({ id })).toMatchObject({
      localDate: '2027-03-11',
      dueAt: '2027-03-11T14:00:00.000Z',
    })
    await app.restart({ restored: titan })
    const next = () => titan.owner({
      args: [
        'schedule',
        '--id',
        id,
      ],
    })
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({
      list: [
        {
          id,
          when: 'every 3 days at 09:00',
        },
      ],
    })
    expect(await next()).toMatchObject({
      schedule: { when },
      nextRun: '2027-03-14T13:00:00.000Z',
    })
    advance({ at: '2027-03-14T13:00:00.000Z' })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({ localDate: '2027-03-14' })
    advance({ at: '2027-03-12T14:00:00.000Z' })
    await app.restart({ restored: titan })
    expect(await next()).toMatchObject({ nextRun: '2027-03-17T13:00:00.000Z' })
    expect(saved({ id }).runs).toHaveLength(2)
    advance({ at: '2027-04-12T15:00:00.000Z' })
    expect(await latest({
      id,
      count: 3,
    })).toMatchObject({
      localDate: '2027-04-10',
      late: true,
    })
    expect(await next()).toMatchObject({ nextRun: '2027-04-13T13:00:00.000Z' })
    await app.restart({ restored: titan })
    expect(saved({ id }).runs).toHaveLength(3)
    vi.stubEnv(
      'TZ',
      'Europe/Paris',
    )
    expect(await next()).toMatchObject({ nextRun: '2027-04-13T07:00:00.000Z' })
  },
)

test(
  'day intervals longer than a week preview, validate and appear in the calendar from their first date',
  async () => {
    vi.stubEnv(
      'TZ',
      'UTC',
    )
    advance({ at: '2027-01-01T00:00:00.000Z' })
    const titan = await app.titan()
    const preview = ({ days }: { days: number }) => titan.owner({
      args: [
        'schedule',
        '--preview',
        JSON.stringify({
          kind: 'every-days',
          date: '2027-01-02',
          time: '09:00',
          days,
        }),
      ],
    })
    expect(await preview({ days: 30 })).toMatchObject({ nextRun: '2027-01-02T09:00:00.000Z' })

    for (const days of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER,
    ]) {
      expect(await titan.ownerRefused({
        args: [
          'schedule',
          '--preview',
          JSON.stringify({
            kind: 'every-days',
            date: '2027-01-02',
            time: '09:00',
            days,
          }),
        ],
      })).toMatchObject({ code: 'VALIDATION_ERROR' })
    }

    const id = randomUUID()
    await save({
      titan,
      id,
      when: {
        kind: 'every-days',
        firstDate: '2027-01-02',
        time: '09:00',
        days: 30,
      },
    })
    advance({ at: '2027-01-20T00:00:00.000Z' })
    expect(await latest({ id })).toMatchObject({
      localDate: '2027-01-02',
      late: true,
    })
    const calendar = await titan.owner({
      args: [
        'schedule',
        '--from',
        '2027-01-21',
        '--days',
        '42',
      ],
    }) as { calendar: ScheduleCalendar }
    const shown = calendar.calendar.find(entry => entry.entry.id === id)
    expect(shown?.runs.map(run => run.at)).toEqual([
      '2027-02-01T09:00:00.000Z',
      '2027-03-03T09:00:00.000Z',
    ])
  },
)
