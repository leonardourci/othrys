// Runs for: apps/server/schedules, apps/server/cli/commands/schedule.ts, apps/server/store/log.ts, apps/server/connection/page-command.ts, apps/server/app/server-tick.ts
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { appendLog } from '#store/log.ts'
import { othrysHome, privateDir } from '#store/storage.ts'
import { startOthrys, openPage, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { readSchedules } from '#schedules/read.ts'
import { deleteSchedule } from '#schedules/files.ts'
import { loadTitan } from '#store/store.ts'
import { readNotifications } from '#notifications/files.ts'
import { workerLine } from '../setup/worker-log.ts'
import { useFakeClock } from '../setup/clock.ts'

const SCHEDULE = '11111111-1111-4111-8111-111111111111'
const RUN = '22222222-2222-4222-8222-222222222222'
const AT = '2026-12-28T03:00:00.000Z'

const CLOCK_AT = '2027-01-01T00:00:00.000Z'
const HOUR = 60 * 60_000
let app: Othrys
let now = Date.parse(CLOCK_AT)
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
      at: Math.min(
        at,
        now + 60_000,
      ),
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
}: {
  titan: Titan
  id: string
  when: unknown
  action?: unknown
  enabled?: boolean
}) => titan.owner({
  args: [
    'schedule',
    '--id',
    id,
    '--save',
    JSON.stringify({
      title: 'Review the guide',
      enabled,
      when,
      action,
    }),
  ],
})

beforeAll(async () => {
  app = await startOthrys({ reminderScheduler: clock })
  const titan = await app.titan()
  const root = join(
    othrysHome(),
    'schedules',
  )
  expect(existsSync(root)).toBe(false)
  expect(await titan.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
  expect(existsSync(root)).toBe(false)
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
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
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
    expect(await other.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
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
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({ schedules: [] })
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
    expect(await titan.owner({ args: ['schedule'] })).toMatchObject({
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
    expect(cache.position).toEqual(position)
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
    const list = await titan.owner({ args: ['schedule'] })
    expect(list.schedules).toEqual(expect.arrayContaining([
      expect.objectContaining({ id }),
      expect.objectContaining({
        id: broken,
        issue: expect.stringContaining('newer log version'),
      }),
    ]))
    await titan.owner({ args: ['schedule'] })
    expect(readFileSync(
      badPath,
      'utf8',
    )).toBe(before)
    const logs = join(
      othrysHome(),
      'logs',
    )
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
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--move-to',
        'removed-titan',
      ],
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
    await save({
      titan,
      id,
      enabled: true,
      when: {
        kind: 'once',
        at: CLOCK_AT,
      },
      action: {
        kind: 'worker',
        project: 'Removed project',
        instructions: 'Read the guide',
        level: 'simple',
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

test(
  'reminders catch up once, keep their notification ID across restart, respect pause and retain failures',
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
      notification: 'queued',
    })
    const notifications = () => readNotifications()!.notices
    expect(notifications()[first.id]).toMatchObject({
      source: 'reminder',
      target: {
        kind: 'schedule',
        id,
      },
      dueAt: first.dueAt,
    })
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const item = saved({ id })
        const {
          notification,
          ...pending
        } = first
        expect(notification).toBe('queued')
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
                ...pending,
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
    const matching = Object.values(notifications()).filter(notice => notice.target.id === id)
    expect(matching).toHaveLength(1)
    const failed = randomUUID()
    await save({
      titan,
      id: failed,
      when: {
        kind: 'once',
        at: '2027-01-01T04:31:00.000Z',
      },
      action: {
        kind: 'reminder',
        text: 'x'.repeat(1001),
      },
    })
    advance({ at: '2027-01-01T04:31:00.000Z' })
    expect(await latest({ id: failed })).toMatchObject({
      status: 'failed',
      detail: expect.any(String),
    })
    await titan.owner({ args: ['pause'] })
    advance({ at: '2027-01-01T10:30:00.000Z' })
    expect(saved({ id }).runs).toHaveLength(1)
    await titan.owner({ args: ['resume'] })
    expect(await latest({
      id,
      count: 2,
    })).toMatchObject({
      status: 'due',
      late: true,
      dueAt: '2027-01-01T10:00:00.000Z',
    })
    expect(saved({ id: failed }).runs).toHaveLength(1)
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
      detail: 'Previous run needs you',
    })
    expect(ownerWait).not.toHaveProperty('taskId')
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
    const date = useFakeClock({
      now: CLOCK_AT,
      dateOnly: true,
    })
    const titan = await app.titan()
    const other = await app.titan()
    const id = randomUUID()
    const when = {
      kind: 'once',
      at: CLOCK_AT,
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
    date.set({ at: '2027-01-02T00:00:00.000Z' })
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
