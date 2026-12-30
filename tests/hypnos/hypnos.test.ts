// Runs for: apps/web/src/hypnos, apps/server/hypnos, apps/server/app, apps/server/cli, apps/server/memory, apps/server/titan, apps/server/workers, apps/server/tasks, apps/server/schedules, apps/server/drawings
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { execFile } from 'node:child_process'
import { setImmediate as backgroundStarted } from 'node:timers/promises'
import { promisify } from 'node:util'
import { syncBuiltinESMExports } from 'node:module'
import { runningSkyTasks } from '#web-hypnos/sky-tasks.ts'
import fs, { chmodSync, rmSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, beforeEach, expect, test, onTestFinished, vi } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { randomUUID } from 'node:crypto'
import { nativeHome } from '#store/native-home.ts'
import { daysFilled } from '#tasks/times.ts'
import { watchFactChanges } from '#app/server-daemon.ts'
import { saveSchedule, scheduleById, recordSchedule } from '#schedules/files.ts'
import { queueScheduleNotices } from '#schedules/notices.ts'
import { schedulesChanged } from '#schedules/changes.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { createHypnos, hypnos } from '#hypnos/hypnos.service.ts'
import { fakeGithubTools } from '../setup/github.ts'
import { writeRecord } from '../setup/fixtures/write-record.ts'
import { removeScratch } from '../setup/scratch.ts'
import { workerLine } from '../setup/worker-log.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const INHIBITOR_PROCESS_TIMEOUT_MS = 30_000

let app: Othrys
let control: Awaited<ReturnType<Othrys['titan']>>
const inhibitor = fakeInhibitor()
let monotonicNow = 0
const runtime = {
  hypnosKeepAwake: {
    ...inhibitor.options,
    platform: 'darwin' as NodeJS.Platform,
    now: () => monotonicNow,
  },
}
const logPath = () => join(
  othrysHome(),
  'hypnos',
  'mode.log',
)
const events = () => readFileSync(
  logPath(),
  'utf8',
).trim()
  .split('\n')
  .map(line => JSON.parse(line))

const failDirectorySync = ({
  dir,
  when = () => true,
}: {
  dir: string
  when?(): boolean
}) => {
  const original = fs.fsyncSync
  const failure = vi.spyOn(
    fs,
    'fsyncSync',
  )
  failure.mockImplementation(() => {
    const [descriptor] = failure.mock.lastCall!

    if (when() && fs.fstatSync(descriptor).ino === fs.statSync(dir).ino) {
      throw Object.assign(
        new Error('Synthetic preference directory sync failure'),
        { code: 'EIO' },
      )
    }

    original(descriptor)
  })
  syncBuiltinESMExports()

  const restore = () => {
    failure.mockRestore(); syncBuiltinESMExports()
  }

  onTestFinished(restore)

  return restore
}

beforeAll(async () => {
  app = await startOthrys(runtime)
  control = await app.titan()
})
beforeEach(async () => {
  await control.owner({
    args: [
      'hypnos',
      '--end',
    ],
  })
})

test(
  'one untimed switch applies to every Titan and creates no per-Titan period files',
  async () => {
    useFakeClock({
      now: '2030-12-28T13:00:00.000Z',
      dateOnly: true,
    })
    const first = await app.titan()
    const second = await app.titan()
    const rules = await first.owner({
      args: [
        'hypnos',
        '--rules',
        'Merge when checks pass\nAtlas: keep the current search results',
      ],
    })
    const started = await first.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'global-mode-first',
      ],
    })
    expect(started.active).toBe(true)
    expect(started.period).toMatchObject({ startedAt: '2030-12-28T13:00:00.000Z' })
    expect(started.period).not.toHaveProperty('wakeAt')
    expect((await second.owner({ args: ['hypnos'] })).period.id).toBe(started.period.id)
    expect(hypnos().context({ titanId: first.id })).toContain('Atlas: keep the current search results')
    expect(hypnos().context({ titanId: second.id })).not.toContain('Atlas:')

    for (const titan of [
      first,
      second,
    ]) {
      expect(hypnos().context({ titanId: titan.id })).toContain('Never spend real money')
      expect(hypnos().context({ titanId: titan.id })).toContain('Never delete real data')
      const folder = join(
        othrysHome(),
        'hypnos',
        titan.id,
      )
      expect(existsSync(folder) ? readdirSync(folder).filter(name => name !== 'rules.md') : []).toEqual([])
    }

    writeFileSync(
      rules.rulesFile,
      'Ask before a release',
    )
    expect(hypnos().context({ titanId: first.id })).toContain('Ask before a release')
    useFakeClock({
      now: '2031-01-04T18:00:00.000Z',
      dateOnly: true,
    })
    await hypnos().checkDue()
    expect((await second.owner({ args: ['hypnos'] })).active).toBe(true)
    await second.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'global-mode-first-end',
      ],
    })
    expect((await first.owner({ args: ['hypnos'] })).active).toBe(false)
    expect(hypnos().context({ titanId: first.id })).toBe('')
  },
)

test(
  'preference edits keep another writer’s text, accept identical retries and survive restart per Titan',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const initial = await titan.owner({ args: ['hypnos'] })
    const rules = 'Atlas: keep the current search results\n'
    const args = [
      'hypnos',
      '--rules',
      rules,
      '--expected-rules',
      initial.rules,
    ]
    const saved = await titan.owner({ args })
    expect(saved.rules).toBe(rules)
    expect((await titan.owner({ args })).rules).toBe(rules)
    expect((await other.owner({ args: ['hypnos'] })).rules).toBe('')
    const outside = 'Ask before a release\n'
    writeFileSync(
      saved.rulesFile,
      outside,
    )
    const refused = await titan.ownerRefused({
      args: [
        'hypnos',
        '--rules',
        'Merge when checks pass\n',
        '--expected-rules',
        rules,
      ],
    })
    expect(refused.code).toBe('REVISION_CONFLICT')
    expect(readFileSync(
      saved.rulesFile,
      'utf8',
    )).toBe(outside)
    await app.restart({ restored: titan })
    expect((await titan.owner({ args: ['hypnos'] })).rules).toBe(outside)
    expect((await other.owner({ args: ['hypnos'] })).rules).toBe('')
    expect((await titan.ownerRefused({
      args: [
        'hypnos',
        '--expected-rules',
        outside,
      ],
    })).code).toBe('VALIDATION_ERROR')
    chmodSync(
      saved.rulesFile,
      0o000,
    )
    expect((await titan.owner({
      args: [
        'hypnos',
        '--rules',
        rules,
      ],
    })).rules).toBe(rules)
  },
)

test(
  'a preference retry re-establishes durability after replacement succeeded but directory sync failed',
  async () => {
    const titan = await app.titan()
    const initial = await titan.owner({ args: ['hypnos'] })
    const folder = join(
      othrysHome(),
      'hypnos',
      titan.id,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const restore = failDirectorySync({ dir: folder })
    const rules = 'Keep the documentation current\n'
    const args = [
      'hypnos',
      '--rules',
      rules,
      '--expected-rules',
      initial.rules,
    ]

    try {
      const before = hypnos().pages().revision
      await titan.ownerRefused({ args })
      expect(readFileSync(
        initial.rulesFile,
        'utf8',
      )).toBe(rules)
      expect(hypnos().pages().revision).toBeGreaterThan(before)
      await titan.ownerRefused({ args })
      restore()
      expect((await titan.owner({ args })).rules).toBe(rules)
    } finally {
      restore()
    }
  },
)

test(
  'a first preference is not acknowledged until its new Titan folder is durable in the hypnos folder',
  async () => {
    const titan = await app.titan()
    const initial = await titan.owner({ args: ['hypnos'] })
    expect(existsSync(dirname(initial.rulesFile))).toBe(false)
    const restore = failDirectorySync({
      dir: join(
        othrysHome(),
        'hypnos',
      ),
      when: () => existsSync(initial.rulesFile),
    })
    const rules = 'Keep the documentation current\n'
    const args = [
      'hypnos',
      '--rules',
      rules,
      '--expected-rules',
      initial.rules,
    ]

    try {
      await titan.ownerRefused({ args })
      expect(readFileSync(
        initial.rulesFile,
        'utf8',
      )).toBe(rules)
      restore()
      expect((await titan.owner({ args })).rules).toBe(rules)
    } finally {
      restore()
    }
  },
)

test(
  'concurrent starts share a period and stable retries never turn the mode on again',
  async () => {
    const first = await app.titan()
    const second = await app.titan()
    const [
      a,
      b,
    ] = await Promise.all([
      first.owner({
        args: [
          'hypnos',
          '--start',
          '--event-id',
          'mode-race-a',
        ],
      }),
      second.owner({
        args: [
          'hypnos',
          '--start',
          '--event-id',
          'mode-race-b',
        ],
      }),
    ])
    expect(a.period.id).toBe(b.period.id)
    const count = events().length
    await first.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'mode-race-a',
      ],
    })
    expect(events()).toHaveLength(count)
    await first.ownerRefused({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'mode-race-a',
      ],
    })
    await second.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    expect((await first.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'mode-race-a',
      ],
    })).active).toBe(false)
  },
)

test(
  'restart restores the same global period and leaves old timed-night files untouched',
  async () => {
    const titan = await app.titan()
    const oldDir = join(
      othrysHome(),
      'hypnos',
      '2030-01-01-0000--old-period',
    )
    mkdirSync(
      oldDir,
      { recursive: true },
    )
    const oldFile = join(
      oldDir,
      'night.log',
    )
    const oldText = '{"old":"timed-night"}\n'
    writeFileSync(
      oldFile,
      oldText,
    )
    const started = await titan.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'mode-restart',
      ],
    })
    const before = readFileSync(
      logPath(),
      'utf8',
    )
    await app.restart({ restored: titan })
    const restored = await titan.owner({ args: ['hypnos'] })
    expect(restored.active).toBe(true)
    expect(restored.period.id).toBe(started.period.id)
    expect(readFileSync(
      logPath(),
      'utf8',
    )).toBe(before)
    const later = await app.titan()
    expect(hypnos().context({ titanId: later.id })).toContain('Never delete real data')
    await later.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await app.restart({ restored: titan })
    expect((await titan.owner({ args: ['hypnos'] })).active).toBe(false)
    await hypnos().checkDue()
    await backgroundStarted()
    expect(Object.keys(loadTitan({ titanId: titan.id }).state.eventIds)
      .some(id => id.startsWith(`hypnos:${started.period.id}:summary:`))).toBe(false)
    expect(existsSync(join(
      othrysHome(),
      'hypnos',
      titan.id,
    ))).toBe(false)
    expect(readFileSync(
      oldFile,
      'utf8',
    )).toBe(oldText)
  },
)

test(
  'the global journal queues one durable notice per Titan and restart does not duplicate it',
  async () => {
    const first = await app.titan()
    const second = await app.titan()
    const started = await first.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'notice-start',
      ],
    })
    const noticeId = ({
      titanId,
      state,
    }: {
      titanId: string
      state: 'on' | 'off'
    }) => `hypnos:${started.period.id}:${state}:${titanId}`

    for (const titan of [
      first,
      second,
    ]) {
      await until({
        what: 'the native Hypnos notice',
        check: () => Object.hasOwn(
          loadTitan({ titanId: titan.id }).state.eventIds,
          noticeId({
            titanId: titan.id,
            state: 'on',
          }),
        ),
      })
    }

    await app.restart({ restored: first })
    await hypnos().checkDue()

    for (const titan of [
      first,
      second,
    ]) {
      const log = readFileSync(
        join(
          othrysHome(),
          'titans',
          titan.id,
          'titan.log',
        ),
        'utf8',
      ).trim()
        .split('\n')
        .map(line => JSON.parse(line))
      expect(log.filter(event => event.id === noticeId({
        titanId: titan.id,
        state: 'on',
      }))).toHaveLength(1)
    }

    const later = await app.titan()
    await until({
      what: 'a new Titan to receive the current mode',
      check: () => Object.hasOwn(
        loadTitan({ titanId: later.id }).state.eventIds,
        noticeId({
          titanId: later.id,
          state: 'on',
        }),
      ),
    })
    await second.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'notice-end',
      ],
    })
    await until({
      what: 'the end notice',
      check: () => Object.hasOwn(
        loadTitan({ titanId: first.id }).state.eventIds,
        noticeId({
          titanId: first.id,
          state: 'off',
        }),
      ),
    })
    const newcomer = await app.titan()
    await hypnos().checkDue()
    await backgroundStarted()
    const toldOfEnd = await withWriter({
      titanId: newcomer.id,
      fn: ({ writer }) => Object.hasOwn(
        writer.state.eventIds,
        noticeId({
          titanId: newcomer.id,
          state: 'off',
        }),
      ),
    })
    expect(toldOfEnd).toBe(false)
  },
)

test(
  'only an active global period owns the inhibitor and an idle tick publishes no change',
  async () => {
    const titan = await app.titan()
    const startedBefore = inhibitor.records().filter(record => record.event === 'started').length
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await until({
      what: 'the owned inhibitor',
      check: () => inhibitor.records().filter(record => record.event === 'started').length === startedBefore + 1,
    })
    const child = inhibitor.records().findLast(record => record.event === 'started')!
    expect(child.args).toEqual([
      '-i',
      '-w',
      String(process.pid),
    ])
    const beforeTick = hypnos().pages().revision
    await hypnos().checkDue()
    expect(hypnos().pages().revision).toBe(beforeTick)
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(startedBefore + 1)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await until({
      what: 'only the owned inhibitor to end',
      check: () => inhibitor.records().some(record => record.event === 'stopped' && record.pid === child.pid),
    })
    const state = hypnos().pages()
    expect(state.available && state.keepAwake.state).toBe('inactive')
  },
)

test(
  'a damaged mode file is preserved and an explicit switch restores control',
  async () => {
    const titan = await app.titan()
    const damaged = '{"cut off":'
    await app.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        logPath(),
        damaged,
      ),
    })
    expect((await titan.owner({ args: ['hypnos'] })).available).toBe(false)

    for (const use of [
      ['--summary'],
      [
        '--result',
        'Checked',
      ],
    ]) {
      expect((await titan.ownerRefused({
        args: [
          'hypnos',
          ...use,
        ],
      })).code).toBe('VALIDATION_ERROR')
    }

    const restored = await titan.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'recover-mode',
      ],
    })
    expect(restored.active).toBe(true)
    expect(restored.recoveredFile).toContain('mode.log.unreadable-')
    expect(readFileSync(
      restored.recoveredFile,
      'utf8',
    )).toBe(damaged)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'an exited inhibitor is retried on a later tick at most once a minute, never by a read',
  async () => {
    const titan = await app.titan()
    const recordedBefore = inhibitor.records().length
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await until({
      what: 'an active inhibitor',
      check: () => {
        const page = hypnos().pages()

        return page.available && page.keepAwake.state === 'active'
      },
    })
    await until({
      what: 'the current inhibitor to record its startup',
      check: () => inhibitor.records().slice(recordedBefore)
        .some(record => record.event === 'started'),
    })
    const child = inhibitor.records().slice(recordedBefore)
      .find(record => record.event === 'started')!
    const count = inhibitor.records().filter(record => record.event === 'started').length
    process.kill(
      child.pid,
      'SIGTERM',
    )
    await until({
      what: 'the failed protection state',
      check: () => {
        const page = hypnos().pages()

        return page.available && page.keepAwake.state === 'failed'
      },
    })
    await hypnos().checkDue()
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(count)
    monotonicNow += 60_000
    await titan.owner({ args: ['hypnos'] })
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(count)
    await hypnos().checkDue()
    await until({
      what: 'one replacement inhibitor',
      check: () => inhibitor.records().filter(record => record.event === 'started').length === count + 1,
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'workers get the whole current preference list only in active inputs and one removal after returning',
  async () => {
    const titan = await app.titan()
    const { folder } = await titan.startTask({ key: 'active-rules' })
    const received = () => app.claude.sessions
      .filter(session => session.cwd === folder)
      .flatMap(session => session.received)
    expect(received().join('\n')).not.toContain('<othrys-hypnos')
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Merge when checks pass\nOther project: ask before a release',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    let before = received().length
    await titan.owner({
      args: [
        'reply',
        'active-rules',
        '--text',
        'Continue the approved work',
      ],
    })
    await until({
      what: 'active rules on the worker input',
      check: () => received().slice(before)
        .some(text => text.includes('<othrys-hypnos period=')),
    })
    const activeInputs = received().slice(before)
      .join('\n')
    expect(activeInputs).toContain('Other project: ask before a release')
    expect(activeInputs).toContain('--decision')
    expect(activeInputs).not.toContain('--write-summary')
    expect(received().slice(before)
      .join('\n')).toContain('Never spend real money')
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    before = received().length
    await titan.owner({
      args: [
        'reply',
        'active-rules',
        '--text',
        'Continue with the ordinary instructions',
      ],
    })
    await until({
      what: 'one active-context removal',
      check: () => received().slice(before)
        .some(text => text.includes('Hypnos is off. Ordinary instructions apply.')),
    })
    before = received().length
    await titan.owner({
      args: [
        'reply',
        'active-rules',
        '--text',
        'One more ordinary input',
      ],
    })
    await until({
      what: 'the next ordinary input',
      check: () => received().slice(before)
        .some(text => text.includes('One more ordinary input')),
    })
    expect(received().slice(before)
      .join('\n')).not.toContain('<othrys-hypnos')
  },
)

test(
  'a delayed first end cannot end a replacement period, but accepted retries and concurrent starts coalesce',
  async () => {
    const titan = await app.titan()
    const first = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'guarded-end-p',
        '--expected-period',
        first.period.id,
      ],
    })
    const next = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    expect(next.period.id).not.toBe(first.period.id)
    const retried = await titan.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'guarded-end-p',
        '--expected-period',
        first.period.id,
      ],
    })
    expect(retried.active).toBe(true)
    expect(retried.period.id).toBe(next.period.id)
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'delayed-first-end',
        '--expected-period',
        first.period.id,
      ],
    })
    const coalesced = await titan.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'concurrent-guarded-start',
        '--expected-period',
        first.period.id,
      ],
    })
    expect(coalesced.period.id).toBe(next.period.id)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'failed damaged-journal replacement preserves the authority and unknown state through restart',
  async () => {
    const titan = await app.titan()
    const damaged = '{"torn mode":'
    await app.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        logPath(),
        damaged,
      ),
    })
    const original = fs.openSync
    const failure = vi.spyOn(
      fs,
      'openSync',
    // eslint-disable-next-line othrys/object-params -- Node owns openSync’s positional arguments.
    ).mockImplementation((...args) => {
      const target = String(args[0])
      const stage = target.startsWith(`${logPath()}.`) && target.endsWith('.next')
      const replacing = target === logPath() || stage

      if (replacing && args[1] !== 'r') {
        throw Object.assign(
          new Error('Synthetic replacement write failure'),
          { code: 'EIO' },
        )
      }

      return original(...args)
    })
    syncBuiltinESMExports()

    const restore = () => {
      failure.mockRestore(); syncBuiltinESMExports()
    }

    onTestFinished(restore)
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'failed-recovery',
      ],
    })
    expect(readFileSync(
      logPath(),
      'utf8',
    )).toBe(damaged)
    expect((await titan.owner({ args: ['hypnos'] })).available).toBe(false)
    restore()
    await app.restart({ restored: titan })
    expect((await titan.owner({ args: ['hypnos'] })).available).toBe(false)
    const ended = await titan.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'successful-recovery',
      ],
    })
    expect(ended.active).toBe(false)
    expect((await titan.owner({
      args: [
        'hypnos',
        '--history',
      ],
    })).periods).toEqual([])
    expect((await titan.ownerRefused({
      args: [
        'hypnos',
        '--summary',
      ],
    })).code).toBe('NOT_FOUND')
    expect(readFileSync(
      ended.recoveredFile,
      'utf8',
    )).toBe(damaged)
  },
)

test(
  'a first start that could not create its folder succeeds when retried, without a restart',
  async () => {
    const titan = await app.titan()
    const folder = join(
      othrysHome(),
      'hypnos',
    )
    await app.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(
          folder,
          { recursive: true },
        )
        symlinkSync(
          join(
            othrysHome(),
            'missing-hypnos-target',
          ),
          folder,
        )
      },
    })
    const args = [
      'hypnos',
      '--start',
      '--event-id',
      'start-without-folder',
    ]
    await titan.ownerRefused({ args })
    unlinkSync(folder)
    expect((await titan.owner({ args })).active).toBe(true)
    expect(events().map(event => event.id)).toEqual(['start-without-folder'])
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'unreadable preferences never misreport a durable switch or remove fixed rules from input',
  async () => {
    const titan = await app.titan()
    const saved = await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Merge when checks pass',
      ],
    })
    rmSync(saved.rulesFile)
    mkdirSync(saved.rulesFile)
    const started = await titan.owner({
      args: [
        'hypnos',
        '--start',
        '--event-id',
        'rules-io-start',
      ],
    })
    expect(started.active).toBe(true)
    expect(started.rulesError).toContain('Preferences could not be read')
    const context = hypnos().context({ titanId: titan.id })
    expect(context).toContain('Never spend real money')
    expect(context).toContain('Never delete real data')
    expect(context).toContain('Do not assume any missing preferences')
    const ended = await titan.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'rules-io-end',
      ],
    })
    expect(ended.active).toBe(false)
    expect(ended.rulesError).toContain('Preferences could not be read')
    expect((await titan.owner({
      args: [
        'hypnos',
        '--end',
        '--event-id',
        'rules-io-end',
      ],
    })).active).toBe(false)
    await flushLogs()
    const failures = logFiles().flatMap(file => readFileSync(
      file.path,
      'utf8',
    )
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line)))
      .filter(line => line.operation === 'hypnos.preferences' && line.titanId === titan.id)
    expect(failures).toHaveLength(1)
    expect(failures[0].level).toBe('warn')
    rmSync(
      saved.rulesFile,
      { recursive: true },
    )
  },
)

test(
  'the clock is an on-demand computer reading and never dirties the mode page',
  async () => {
    const titan = await app.titan()
    const clock = useFakeClock({
      now: '2030-12-28T12:00:00Z',
      dateOnly: true,
    })
    const before = hypnos().pages()
    const first = await titan.owner({
      args: [
        'hypnos',
        '--clock',
      ],
    })
    expect(first.now).toBe(Date.parse('2030-12-28T12:00:00Z'))
    clock.set({ at: '2030-12-28T12:02:00Z' })
    const second = await titan.owner({
      args: [
        'hypnos',
        '--clock',
      ],
    })
    expect(second.now - first.now).toBe(120_000)
    expect(hypnos().pages()).toEqual(before)
    expect(hypnos().pages()).not.toHaveProperty('now')
  },
)

test(
  'a task whose child is working remains a running mark after its own turn finishes',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'child-work' })
    const card = await titan.task({ key: 'child-work' })
    const state = loadTitan({ titanId: titan.id }).state
    const parent = {
      ...state.cards[card.id]!,
      sessionActivity: 'finished' as const,
      facts: {
        unmetPrerequisites: [],
        childWorking: true,
      },
    }
    const shown = {
      ...state,
      cards: {
        ...state.cards,
        [card.id]: parent,
      },
    }
    const navigation = {
      titanId: titan.id,
      page: 'titan',
      search: '',
      section: '',
      titans: [],
    }
    const tasks = runningSkyTasks({
      workspaces: [
        {
          state: shown,
          actions: {},
          navigation,
        },
      ],
      titans: [],
    })
    expect(tasks.map(task => task.id)).toContain(card.id)
    const finished = {
      ...shown,
      cards: {
        ...shown.cards,
        [card.id]: {
          ...parent,
          facts: {
            ...parent.facts,
            childWorking: false,
          },
        },
      },
    }
    expect(runningSkyTasks({
      workspaces: [
        {
          state: finished,
          actions: {},
          navigation,
        },
      ],
      titans: [],
    }).map(task => task.id)).not.toContain(card.id)
  },
)

test(
  'a busy existing Titan takes current rules through its ordinary wake without interruption',
  async () => {
    const titan = await app.titan()
    const starter = await app.titan()
    const ordinary = await titan.chat({ text: 'An ordinary first message' })
    expect(ordinary.received.join('\n')).not.toContain('<othrys-hypnos')
    const busy = app.claude.plan({
      titan: titan.id,
      text: 'Keep this turn running',
      hold: true,
      reply: 'The turn is complete.',
    })

    try {
      const session = await titan.chat({ text: 'Keep this turn running' })
      const before = session.received.length
      const interrupts = session.interrupts ?? 0
      await titan.owner({
        args: [
          'hypnos',
          '--rules',
          'Ask before a release',
        ],
      })
      await starter.owner({
        args: [
          'hypnos',
          '--start',
        ],
      })
      expect(session.interrupts ?? 0).toBe(interrupts)
      busy.release()
      const inputs = () => app.claude.sessions
        .filter(item => item.env.OTHRYS_TITAN === titan.id && item.env.OTHRYS_ACTOR === 'titan')
        .flatMap(item => item.received)
      await until({
        what: 'the ordinary Titan wake to carry active rules',
        check: () => inputs().slice(before)
          .some(text => text.includes('<othrys-hypnos period=')),
      })
      expect(session.interrupts ?? 0).toBe(interrupts)
      expect(inputs().slice(before)
        .join('\n')).toContain('Ask before a release')
      expect(inputs().slice(before)
        .join('\n')).toContain('Never delete real data')
      await starter.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
      await until({
        what: 'the ordinary end wake to clear active context',
        check: () => inputs().some(text => text.includes('Hypnos is off. Ordinary instructions apply.')),
      })
    } finally {
      busy.release()
      await starter.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
    }
  },
)

test(
  'the inhibitor watches only its owner and exits when that owner dies',
  async () => {
    const adapter = new URL(
      '../../apps/server/hypnos/keep-awake-mac.ts',
      import.meta.url,
    ).href
    const code = `const {startMacInhibitor}=await import(${JSON.stringify(adapter)}); const child=await startMacInhibitor({command:${JSON.stringify(inhibitor.options.command)},exited:()=>{}}); process.stdout.write(JSON.stringify({child:child.pid,owner:process.pid}),()=>process.exit(0));`
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--experimental-strip-types',
        '--conditions=source',
        '--input-type=module',
        '-e',
        code,
      ],
      { timeout: INHIBITOR_PROCESS_TIMEOUT_MS },
    )
    const owned = JSON.parse(stdout)
    await until({
      what: 'the fake inhibitor to observe its owner exit',
      check: () => inhibitor.records().some(record => record.pid === owned.child && record.event === 'stopped' && record.cause === 'watched process exited'),
    })
    const started = inhibitor.records().find(record => record.pid === owned.child && record.event === 'started')!
    expect(started.watched).toBe(owned.owner)
    expect(started.watched).not.toBe(process.pid)
  },
)

test.each([
  { damaged: false },
  { damaged: true },
])(
  'a failed sync keeps the written period or preserves invalid lifecycle data (damaged: $damaged)',
  async ({ damaged }) => {
    const titan = await app.titan()
    const actionId = `uncertain-sync-${damaged}`
    const original = fs.fsyncSync

    const failure = vi.spyOn(
      fs,
      'fsyncSync',
    // eslint-disable-next-line othrys/object-params -- Node owns fsyncSync’s positional descriptor.
    ).mockImplementation(fd => {
      if (existsSync(logPath()) && fs.fstatSync(fd).ino === fs.statSync(logPath()).ino) {
        throw Object.assign(
          new Error('Synthetic journal sync failure'),
          { code: 'EIO' },
        )
      }

      original(fd)
    })
    syncBuiltinESMExports()

    const restore = () => {
      failure.mockRestore(); syncBuiltinESMExports()
    }

    onTestFinished(restore)
    const args = [
      'hypnos',
      '--start',
      '--event-id',
      actionId,
    ]

    try {
      await titan.ownerRefused({ args })
      const saved = events().find(event => event.id === actionId)!
      expect(saved.periodId).toBeTruthy()
      expect((await titan.owner({ args: ['hypnos'] })).available).toBe(false)
      await titan.ownerRefused({ args })
      expect(events().filter(event => event.id === actionId)).toHaveLength(1)

      if (damaged) {
        const invalid = `${JSON.stringify({
          ...saved,
          periodId: null,
        })}\n`
        writeFileSync(
          logPath(),
          invalid,
        )
        restore()
        const repaired = await titan.owner({
          args: [
            'hypnos',
            '--end',
            '--event-id',
            'repair-invalid-lifecycle',
          ],
        })
        expect(repaired.active).toBe(false)
        expect(readFileSync(
          repaired.recoveredFile,
          'utf8',
        )).toBe(invalid)

        return
      }

      restore()
      const accepted = await titan.owner({ args })
      expect(accepted.active).toBe(true)
      expect(accepted.period.id).toBe(saved.periodId)
      await app.restart({ restored: titan })
      const recovered = await titan.owner({ args: ['hypnos'] })
      expect(recovered.period.id).toBe(saved.periodId)
      expect(events().filter(event => event.id === actionId)).toHaveLength(1)
    } finally {
      restore()
      await titan.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
    }
  },
)

function periodFolder({
  titanId,
  periodId,
}: {
  titanId: string
  periodId: string
}) {
  const folder = join(
    othrysHome(),
    'hypnos',
    titanId,
  )
  const name = readdirSync(folder).find(entry => entry.endsWith(`--${periodId}`))

  if (!name) {
    throw new Error(`No saved content for period ${periodId}`)
  }

  return join(
    folder,
    name,
  )
}

test(
  'a worker decision keeps its original author, task and preferences on retry, including after a move and restart',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const { worker } = await titan.startTask({ key: 'review-terms' })
    const { id } = await titan.task({ key: 'review-terms' })
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Check the contract',
      ],
    })
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const args = [
      'hypnos',
      '--decision',
      'Hold the release',
      '--why',
      'Missing approval',
      '--basis',
      'Owner, message 42',
      '--effect',
      'No deployment',
      '--alternatives',
      'Shipping now risks a rollback',
      '--event-id',
      'terms-hold',
    ]
    const agent = titan.as({ session: worker })
    const first = await agent.run({ args })
    expect(first.notices ?? []).toEqual([])
    expect(first.record).toMatchObject({
      taskId: id,
      actor: `worker:${id}`,
      titanId: titan.id,
      periodId: period.id,
      preferences: 'Check the contract',
      basis: 'Owner, message 42',
      effect: 'No deployment',
      why: 'Missing approval',
      alternatives: 'Shipping now risks a rollback',
    })
    expect(first.gaps).toEqual([])
    await titan.owner({
      args: [
        'hypnos',
        '--rules',
        'Ask before shipping',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'move',
        id,
        '--to-titan',
        other.id,
      ],
    })
    await app.restart({ restored: titan })
    const retry = await agent.run({ args })
    expect(retry.duplicate).toBe(true)
    expect(retry.record).toEqual(first.record)
    await agent.refused({ args: args.map(value => value === 'Owner, message 42' ? 'My choice' : value) })
    const late = await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Terms reviewed',
        '--task',
        id,
      ],
    })
    expect(late.record.taskId).toBe(id)
    expect(late.gaps).toEqual(expect.arrayContaining([
      'proof',
      'state',
    ]))
    const path = join(
      periodFolder({
        titanId: titan.id,
        periodId: period.id,
      }),
      'records.log',
    )
    expect(readFileSync(
      path,
      'utf8',
    ).trim()
      .split('\n')).toHaveLength(2)
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'sparse reports preserve damaged lines and an incomplete tail, and explicit late reports stay in the selected period',
  async () => {
    const titan = await app.titan()
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const sparse = await titan.owner({
      args: [
        'hypnos',
        '--decision',
        'Try the fallback',
      ],
    })
    expect(sparse.record.taskId).toBe('$titan')
    expect(sparse.gaps).toEqual(expect.arrayContaining([
      'basis',
      'why',
      'effect',
      'alternatives',
    ]))
    const folder = periodFolder({
      titanId: titan.id,
      periodId: period.id,
    })
    const path = join(
      folder,
      'records.log',
    )
    expect(readdirSync(folder)).toEqual(['records.log'])
    const damaged = Buffer.concat([
      readFileSync(path),
      Buffer.from('invalid\n{"torn":'),
      Buffer.from([0xff]),
    ])
    writeFileSync(
      path,
      damaged,
    )
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const result = [
      'hypnos',
      '--result',
      'Recovered',
      '--state',
      'done',
      '--proof',
      'Receipt 40',
      '--event-id',
      'fallback-result',
    ]
    const latest = await titan.owner({ args: result })
    expect(latest.record.periodId).toBe(period.id)
    expect(latest.warnings).toHaveLength(2)
    const readable = await titan.owner({
      args: [
        'hypnos',
        '--summary',
      ],
    })
    expect(readable.reports).toMatchObject([
      { summary: 'Try the fallback' },
      { summary: 'Recovered' },
    ])
    expect(readable.warnings).toHaveLength(2)
    expect(latest.gaps).toEqual([])
    const next = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const late = await titan.owner({
      args: [
        ...result,
        '--period',
        period.id,
      ],
    })
    expect(late.duplicate).toBe(true)
    const added = await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Verified',
        '--period',
        period.id,
      ],
    })
    expect(added.record.periodId).toBe(period.id)
    const saved = readFileSync(path)
    expect(saved.subarray(
      0,
      damaged.length,
    )).toEqual(damaged)
    const appended = saved.subarray(damaged.length).toString()
      .split('\n')
    expect(appended[0]).toBe('')
    expect(appended.slice(
      1,
      -1,
    ).map(line => JSON.parse(line))).toEqual([
      latest.record,
      added.record,
    ])
    expect(readdirSync(dirname(folder)).some(entry => entry.includes(next.period.id))).toBe(false)
    const history = await titan.owner({
      args: [
        'hypnos',
        '--history',
      ],
    })
    expect(history.periods.slice(
      0,
      2,
    )).toMatchObject([
      { period: { id: next.period.id } },
      { period: { id: period.id } },
    ])
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--result',
        'Unassigned',
        '--period',
        'missing',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

const summaryArgs = ({
  periodId,
  source,
  revision,
  body,
  id,
}: {
  periodId: string
  source: string
  revision: number
  body: string
  id: string
}) => [
  'hypnos',
  '--write-summary',
  body,
  '--period',
  periodId,
  '--source',
  source,
  '--expected-revision',
  String(revision),
  '--event-id',
  id,
  '--actor',
  'titan',
]

test(
  'summary saves compare both the facts and the prose revision and remember an older retry after restart',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const read = () => titan.owner({
      args: [
        'hypnos',
        '--summary',
      ],
    })
    const empty = await read()
    expect(empty.summary).toBeNull()
    const original = {
      periodId: period.id,
      revision: 0,
      source: empty.source,
      body: '# First\nA note',
      id: 'first-save',
    }
    expect((await titan.ownerRefused({
      args: summaryArgs({
        ...original,
        source: '   ',
      }),
    })).code).toBe('VALIDATION_ERROR')
    await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Reviewed',
        '--proof',
        'Receipt 112',
      ],
    })
    expect((await titan.ownerRefused({ args: summaryArgs(original) })).code).toBe('REVISION_CONFLICT')
    const current = await read()
    expect(current.reports).toMatchObject([
      {
        summary: 'Reviewed',
        gaps: ['state'],
      },
    ])
    expect(current.source).not.toBe(empty.source)
    expect((await other.owner({
      args: [
        'hypnos',
        '--summary',
      ],
    })).reports).toEqual([])
    const first = summaryArgs({
      ...original,
      source: current.source,
    })
    const saved = await titan.owner({ args: first })
    expect(saved.revision).toBe(1)
    const after = await read()
    expect(after.summary).toMatchObject({
      body: original.body,
      actor: 'titan',
      source: current.source,
      revision: 1,
    })
    expect(after.behind).toBe(false)
    const revised = {
      ...original,
      source: current.source,
      body: 'More detail',
      id: 'revision-two',
    }
    expect((await titan.ownerRefused({ args: summaryArgs(revised) })).code).toBe('REVISION_CONFLICT')
    await titan.owner({
      args: summaryArgs({
        ...revised,
        revision: 1,
      }),
    })
    await app.restart({ restored: titan })
    expect(await titan.owner({ args: first })).toMatchObject({
      duplicate: true,
      revision: 1,
    })
    await titan.ownerRefused({ args: first.map(value => value === original.body ? 'Other words' : value) })
    const latest = await read()
    expect(latest.source).toBe(current.source)
    expect(latest.summary).toMatchObject({
      body: revised.body,
      revision: 2,
    })
    const history = await titan.owner({
      args: [
        'hypnos',
        '--history',
      ],
    })
    expect(history.periods[0]).toMatchObject({
      period,
      summary: {
        revision: 2,
        at: latest.summary.at,
      },
    })
    expect((await other.owner({
      args: [
        'hypnos',
        '--history',
      ],
    })).periods[0].summary).toBeNull()
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    expect((await titan.ownerRefused({
      args: summaryArgs({
        ...revised,
        revision: 2,
        id: 'still-active',
      }),
    })).code).toBe('REVISION_CONFLICT')
    await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Additional check',
        '--period',
        period.id,
      ],
    })
    const late = await read()
    expect(late.behind).toBe(true)
    const final = summaryArgs({
      ...original,
      revision: 2,
      body: 'Final check',
      source: late.source,
      id: 'final-save',
    })
    await titan.owner({ args: final })
    expect((await read()).summary.body).toBe('Final check')
    const path = join(
      periodFolder({
        titanId: titan.id,
        periodId: period.id,
      }),
      'summary.md',
    )
    const truncated = readFileSync(
      path,
      'utf8',
    ).slice(
      0,
      -1,
    )
    writeFileSync(
      path,
      truncated,
    )
    const damaged = await read()
    expect(damaged.summary).toBeNull()
    expect(damaged.warnings.length).toBeGreaterThan(0)
    const damagedHistory = await titan.owner({
      args: [
        'hypnos',
        '--history',
      ],
    })
    expect(damagedHistory.periods).toContainEqual({
      period: expect.objectContaining({ id: period.id }),
      summary: null,
      warnings: [expect.stringContaining(period.id)],
    })
    await titan.ownerRefused({ args: final })
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(truncated)
  },
)

test(
  'activity without reports, owner waits, schedules and merges stay on their recorded Titan and period',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const key = 'native-evidence'
    await titan.startTask({ key })
    const { id } = await titan.task({ key })
    await workerLine({
      titan,
      key,
      line: 'needs-you: Which contract?',
    })
    await titan.owner({
      args: [
        'link',
        id,
        '--url',
        'https://github.com/o/native/pull/7',
        '--state',
        'merged',
      ],
    })
    await titan.owner({
      args: [
        'schedule',
        '--id',
        '677f335e-b6d5-42db-9abb-5dcd16ce70e9',
        '--save',
        JSON.stringify({
          enabled: true,
          title: 'Contract reminder',
          when: {
            kind: 'once',
            at: '2099-01-01T00:00:00.000Z',
          },
          action: {
            kind: 'reminder',
            text: 'Check the contract',
          },
        }),
      ],
    })
    await titan.owner({
      args: [
        'outcome',
        id,
        'done',
        '--note',
        'Reviewed terms',
      ],
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const args = [
      'hypnos',
      '--summary',
      '--period',
      period.id,
    ]
    const ended = await titan.owner({ args })
    expect(ended.reports).toEqual([])
    expect(ended.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'activity',
        taskId: id,
        titanId: titan.id,
      }),
      expect.objectContaining({
        kind: 'wait',
        text: expect.stringContaining('Which contract?'),
      }),
      expect.objectContaining({
        kind: 'merge',
        url: 'https://github.com/o/native/pull/7',
      }),
      expect.objectContaining({
        kind: 'schedule',
        title: 'Contract reminder',
      }),
      expect.objectContaining({
        kind: 'outcome',
        text: expect.stringContaining('Reviewed terms'),
      }),
    ]))
    await titan.owner({
      args: [
        'outcome',
        id,
        '--clear',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'move',
        id,
        '--to-titan',
        other.id,
      ],
    })
    await other.owner({
      args: [
        'outcome',
        id,
        'done',
        '--note',
        'Later outcome',
      ],
    })
    await app.restart({ restored: titan })
    const earlier = await titan.owner({ args })
    expect(earlier.facts).toEqual(ended.facts)
    expect(earlier.source).toBe(ended.source)
    expect((await other.owner({ args })).facts).toEqual([])
    await other.owner({
      args: [
        'hypnos',
        '--result',
        'Late evidence',
        '--task',
        id,
        '--period',
        period.id,
      ],
    })
    expect((await other.owner({ args })).reports).toMatchObject([
      {
        taskId: id,
        summary: 'Late evidence',
      },
    ])
  },
)

test(
  'a saved summary keeps the exact drawing it cited when later versions appear in another period',
  async () => {
    const titan = await app.titan()
    const {
      worker,
      folder,
    } = await titan.startTask({ key:'preview' })
    const page = join(
      folder,
      'proposal.html',
    )

    const draw = async ({ body }: { body: string }) => {
      writeFileSync(
        page,
        `<!doctype html><title>Proposal</title><h1>${body}</h1>`,
      )

      return titan.as({ session: worker }).run({
        args: [
          'drawing',
          '--page',
          page,
        ],
      })
    }

    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const { task } = await draw({ body: 'First' })
    const args = [
      'hypnos',
      '--summary',
      '--period',
      period.id,
    ]
    const current = await titan.owner({ args })
    await titan.as({ session: worker }).refused({
      args: summaryArgs({
        periodId: period.id,
        source: current.source,
        revision: 0,
        body: 'Not the Titan',
        id: 'worker-attempt',
      }),
    })
    expect(current.drawings).toMatchObject([
      {
        taskId: task,
        name: 'proposal',
        number: 1,
      },
    ])
    await titan.owner({
      args: summaryArgs({
        periodId: period.id,
        source: current.source,
        revision: 0,
        body: 'See the proposal.',
        id: 'show-proposal',
      }),
    })
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
    const ended = await titan.owner({ args })
    await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    expect((await draw({ body: 'Second' })).version).toBe(2)
    const earlier = await titan.owner({ args })
    expect(earlier.summary).toEqual(ended.summary)
    expect(earlier.summary.drawings).toEqual(current.drawings)
    expect(earlier.drawings).toEqual(current.drawings)
    expect(earlier.source).toBe(ended.source)
    expect(readdirSync(periodFolder({
      titanId: titan.id,
      periodId: period.id,
    }))).toEqual(['summary.md'])
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

test(
  'meaningful changes share a pending wake while the ordinary Titan is busy, and summary reads and turns never feed it back',
  async () => {
    const titan = await app.titan()
    await titan.chat({ text: 'Keep an eye on the export' })
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const read = () => titan.owner({
      args: [
        'hypnos',
        '--summary',
      ],
    })
    const inputs = () => app.claude.sessions.filter(item => item.env.OTHRYS_TITAN === titan.id && item.env.OTHRYS_ACTOR === 'titan').flatMap(item => item.received)
    await until({
      what: 'the active summary template',
      check: () => inputs().some(text => text.includes('--write-summary')),
    })
    const busy = app.claude.plan({
      titan: titan.id,
      text: 'Investigate export',
      hold: true,
      reply: 'Checked.',
    })

    try {
      const turn = await titan.chat({ text: 'Investigate export' })
      const interrupts = turn.interrupts ?? 0
      const before = inputs().length
      const summaryWakes = () => inputs().slice(before)
        .flatMap(text => text.split('Update the summary').slice(1))
        .filter(text => text.includes(period.id))
      const source = (await read()).source
      await titan.owner({
        args: [
          'hypnos',
          '--result',
          'First checkpoint',
        ],
      })
      await titan.owner({
        args: [
          'hypnos',
          '--decision',
          'Keep export',
        ],
      })
      const latest = await read()
      expect(latest.source).not.toBe(source)
      expect(latest.reports).toHaveLength(2)
      expect(turn.interrupts ?? 0).toBe(interrupts)
      expect(summaryWakes()).toHaveLength(0)
      busy.release()
      await until({
        what: 'one ordinary summary wake after the busy turn',
        check: () => summaryWakes().length > 0,
      })
      const save = summaryArgs({
        periodId: period.id,
        source: latest.source,
        revision: 0,
        body: 'Export checked',
        id: 'export-note',
      })
      await titan.owner({ args: save })
      await titan.owner({ args: save })
      await titan.owner({
        args: [
          'hypnos',
          '--history',
        ],
      })
      expect((await read()).source).toBe(latest.source)
      await hypnos().checkDue()
      await backgroundStarted()
      expect(summaryWakes()).toHaveLength(1)
      expect(inputs().slice(before)).toHaveLength(1)
      await app.restart({ restored: titan })
      expect((await read()).behind).toBe(false)
      await hypnos().checkDue()
      expect(summaryWakes()).toHaveLength(1)
      await titan.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
      await until({
        what: 'a request to finish the ended period through ordinary steering',
        check: () => inputs().some(text => text.includes('final summary') && text.includes(period.id)),
      })
    } finally {
      busy.release()
      await titan.owner({
        args: [
          'hypnos',
          '--end',
        ],
      })
    }
  },
)

test.each([
  { timing: 'active' },
  { timing: 'before end' },
  { timing: 'after end' },
])(
  'an unreported task keeps a stable source until its native span closes (Stop $timing)',
  async ({ timing }) => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'held-hypnos' })
    const { period } = await titan.owner({
      args: [
        'hypnos',
        '--start',
      ],
    })
    const held = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('<othrys-worker'),
      partial: 'Working',
      hold: true,
    })
    onTestFinished(() => held.release())
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'held-hypnos',
        '--title',
        'Long export',
        '--folder',
        folder,
        '--brief',
        'Check the export',
        '--harness',
        'claude',
      ],
    })
    await titan.agent({
      cwd: folder,
      received: true,
    })
    const read = () => titan.owner({
      args: [
        'hypnos',
        '--summary',
      ],
    })
    const running = await until({
      what: 'the held turn to appear as running without a report',
      check: async () => {
        const receipt = await read()

        return receipt.facts.some((fact: {
          taskId: string
          text: string
        }) => fact.taskId === task && fact.text.includes('Running')) && receipt
      },
    })
    expect(running.reports).toEqual([])
    expect((await read()).source).toBe(running.source)
    await titan.owner({
      args: summaryArgs({
        periodId: period.id,
        source: running.source,
        revision: 0,
        id: 'during-export',
        body: 'Still exporting',
      }),
    })

    const queueIds = () => Object.keys(loadTitan({ titanId: titan.id }).state.eventIds)
      .filter(id => id.startsWith(`hypnos:${period.id}:`))

    if (timing === 'after end') {
      await switchAway({
        titan,
        active: false,
      })
      await until({
        what: 'the ordinary final summary notice before Stop',
        check: () => queueIds().includes(`hypnos:${period.id}:off:${titan.id}`),
      })
    }

    const noticesBeforeStop = queueIds()
    const baseline = await read()
    const { files } = nativeHome()
    const change = files.change
    const gate = Promise.withResolvers<void>()
    let stopAt: string | undefined
    const heldChange = vi.spyOn(
      files,
      'change',
    ).mockImplementation(async ({ decide }) => {
      const batch = decide({ read: files.read })
      const row = batch.find(item => item.task === task)
      const line = row?.facts.find(fact => fact.t === 'state' && fact.from === 'running')

      if (line) {
        stopAt = line.at

        if (timing === 'before end') {
          await gate.promise
        }
      }

      return change({ decide: () => batch })
    })
    onTestFinished(() => {
      gate.resolve()
      heldChange.mockRestore()
    })
    let before = hypnos().pages().revision
    await titan.owner({
      args: [
        'task',
        'stop',
        task,
      ],
    })
    await until({
      what: 'the native running state to end',
      check: () => stopAt,
    })

    if (timing === 'after end') {
      await until({
        what: 'the stop saved in native task state',
        check: () => nativeHome().files.saved({
          titan: titan.id,
          task,
        })?.value?.status?.at === stopAt,
      })
      await backgroundStarted()
      await hypnos().checkDue()
      await backgroundStarted()
      await withWriter({
        titanId: titan.id,
        fn: () => true,
      })
      expect((await read()).source).toBe(baseline.source)
      expect(queueIds()).toEqual(noticesBeforeStop)

      return
    }

    if (timing === 'before end') {
      await switchAway({
        titan,
        active: false,
      })
      const clipped = await read()
      expect(clipped.facts).toContainEqual(expect.objectContaining({
        taskId: task,
        to: clipped.period.endedAt,
      }))
      before = hypnos().pages().revision
      gate.resolve()
    }

    const stopped = await until({
      what: 'the closed native turn and an invalidation after Stop',
      check: async () => {
        const receipt = await read()

        return hypnos().pages().revision > before && receipt.facts.some((fact: {
          taskId: string
          to?: string
        }) => fact.taskId === task && fact.to === stopAt) && receipt
      },
    })
    expect(stopped.behind).toBe(true)
    expect(stopped.source).not.toBe(running.source)
    expect(stopped.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        taskId: task,
        kind: 'activity',
        to: expect.any(String),
        text: expect.stringContaining('turn started'),
      }),
    ]))
    await titan.owner({
      args: [
        'hypnos',
        '--end',
      ],
    })
  },
)

const switchAway = ({
  titan,
  active,
}: {
  titan: Titan
  active: boolean
}) => titan.owner({
  args: [
    'hypnos',
    active ? '--start' : '--end',
  ],
})
const readAway = ({
  titan,
  period,
}: {
  titan: Titan
  period?: string
}) => titan.owner({
  args: [
    'hypnos',
    '--summary',
    ...(period ? [
      '--period',
      period,
    ] : []),
  ],
})
const pendingSummaries = ({
  titan,
  period,
}: {
  titan: Titan
  period: string
}) =>
  (loadTitan({ titanId: titan.id }).state.contextNotes ?? []).filter(note =>
    !note.handled && note.text.includes(period) && /Update the summary|final summary/.test(note.text))

const askOwner = ({
  titan,
  task,
  text,
}: {
  titan: Titan
  task: string
  text: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    task,
    '--to-owner',
    '--actor',
    'titan',
    '--text',
    text,
  ],
})
const withdrawQuestion = ({
  titan,
  message,
}: {
  titan: Titan
  message: string
}) => titan.owner({
  args: [
    'titan',
    'cancel',
    message,
    '--actor',
    'titan',
  ],
})
const answerTitan = ({
  titan,
  task,
}: {
  titan: Titan
  task: string
}) => titan.owner({
  args: [
    'titan',
    'send',
    '--task',
    task,
    '--text',
    'Continue',
  ],
})
const instructWorker = ({
  titan,
  task,
  text,
  actor,
}: {
  titan: Titan
  task: string
  text: string
  actor?: string
}) => titan.owner({
  args: [
    'send',
    '--task',
    task,
    '--text',
    text,
    ...(actor ? [
      '--actor',
      actor,
      '--about',
      'update',
    ] : []),
  ],
})
const waitsIn = async ({ titan }: { titan: Titan }) =>
  (await readAway({ titan })).facts.filter((fact: { kind: string }) => fact.kind === 'wait')

test(
  'a Titan paused through a whole period gets only the final summary request, not the start or an update it never read',
  async () => {
    const titan = await app.titan()
    await titan.chat({ text: 'Keep checking the export.' })
    await titan.owner({ args: ['pause'] })
    const { period } = await switchAway({
      titan,
      active: true,
    })
    const notes = () => (loadTitan({ titanId: titan.id }).state.contextNotes ?? [])
      .filter(note => note.episode?.startsWith(`hypnos:${period.id}:`))

    const onlyNote = async ({ text }: { text: string }) => {
      await until({
        what: `the pending notice to say "${text}"`,
        check: () => notes().some(note => note.text.includes(text)),
      })
      expect(notes()).toHaveLength(1)
    }

    await onlyNote({ text: 'Hypnos was turned on' })
    await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Export checked',
      ],
    })
    await onlyNote({ text: 'Update the summary' })
    await switchAway({
      titan,
      active: false,
    })
    await onlyNote({ text: 'Write the final summary' })
    const { eventIds } = loadTitan({ titanId: titan.id }).state
    expect(eventIds).toHaveProperty([`hypnos:${period.id}:on:${titan.id}`])
    expect(eventIds).toHaveProperty([`hypnos:${period.id}:off:${titan.id}`])
    const inputs = () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
    const before = inputs().length
    await titan.owner({ args: ['resume'] })
    await until({
      what: 'the final summary request after the pause',
      check: () => inputs().slice(before)
        .some(text => text.includes('Write the final summary') && text.includes(period.id)),
    })
    const delivered = inputs().slice(before)
      .join('\n')
    expect(delivered).not.toContain('Hypnos was turned on')
    expect(delivered).not.toContain('Update the summary')
  },
)

test(
  'a repeated source after two saved titles gets one fresh update, retained while paused through restart',
  async () => {
    const titan = await app.titan()
    await titan.chat({ text: 'Keep checking the export.' })
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export A',
      ],
    })
    const { period } = await switchAway({
      titan,
      active: true,
    })
    const inputs = () => app.claude.sessions.filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')
      .flatMap(session => session.received)
    const delivered = () => inputs().flatMap(input => input.split('Update the summary').slice(1))
      .filter(line => line.includes(period.id))
    const openUpdates = () => pendingSummaries({
      titan,
      period: period.id,
    })
    const updateIds = () => Object.keys(loadTitan({ titanId: titan.id }).state.eventIds)
      .filter(id => id.startsWith(`hypnos:${period.id}:summary:`))

    const save = async ({ count }: { count: number }) => {
      await until({
        what: `the Titan to finish summary delivery ${count}`,
        check: () => delivered().length >= count && openUpdates().some(note => note.shown),
      })
      expect(delivered()).toHaveLength(count)
      const read = await readAway({ titan })
      expect(openUpdates()).toMatchObject([
        {
          episode: expect.stringContaining(read.source),
          checkOnce: true,
          deliveries: 1,
        },
      ])
      const args = summaryArgs({
        id: randomUUID(),
        periodId: period.id,
        source: read.source,
        revision: count - 1,
        body: read.facts.find((fact: { taskId: string }) => fact.taskId === task).title,
      })
      expect(await titan.owner({ args })).toMatchObject({
        duplicate: false,
        revision: count,
      })
      expect(await titan.owner({ args })).toMatchObject({
        duplicate: true,
        revision: count,
      })

      return read.source
    }

    const rename = ({ title }: { title: string }) => titan.owner({
      args: [
        'task',
        'rename',
        task,
        '--title',
        title,
      ],
    })
    await askOwner({
      titan,
      task,
      text: 'Is this export ready?',
    })
    const original = await save({ count: 1 })
    await rename({ title: 'Export B' })
    expect(await save({ count: 2 })).not.toBe(original)
    await titan.owner({ args: ['pause'] })
    await rename({ title: 'Export A' })
    const restored = await readAway({ titan })
    expect(restored.source).toBe(original)
    expect(restored.behind).toBe(true)
    const { id: queuedId } = await until({
      what: 'an outstanding summary for the restored title',
      check: () => openUpdates().find(note => !note.presented && note.episode?.includes(original)),
    })
    expect(openUpdates()).toHaveLength(1)
    const queuedIds = updateIds()
    expect(queuedIds).toHaveLength(3)
    const before = inputs().length
    await app.restart({ restored: titan })
    await hypnos().checkDue()
    expect(openUpdates()).toMatchObject([
      {
        id: queuedId,
        deliveries: 0,
      },
    ])
    expect(inputs().slice(before)).toEqual([])
    await titan.owner({ args: ['resume'] })
    expect(await save({ count: 3 })).toBe(original)
    expect((await readAway({ titan })).behind).toBe(false)
    await app.restart({ restored: titan })
    await backgroundStarted()
    await hypnos().checkDue()
    await backgroundStarted()
    await withWriter({
      titanId: titan.id,
      fn: () => true,
    })
    expect(updateIds()).toEqual(queuedIds)
    expect(openUpdates()).toMatchObject([
      {
        id: queuedId,
        checkOnce: true,
        shown: true,
        deliveries: 1,
      },
    ])
    expect(delivered()).toHaveLength(3)
    expect(inputs().slice(before)).toHaveLength(1)
    await titan.owner({
      args: [
        'titan',
        'processed',
        queuedId,
      ],
    })
    expect(openUpdates()).toEqual([])
    await switchAway({
      titan,
      active: false,
    })
  },
)

test.each([
  { failureAt: 'file read' },
  { failureAt: 'directory lookup' },
])(
  'an inaccessible late report recovers once after access returns and leaves other periods independent ($failureAt)',
  async ({ failureAt }) => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const ids = () => loadTitan({ titanId: titan.id }).state.eventIds
    const damaged = (await switchAway({
      titan,
      active: true,
    })).period.id
    await until({
      what: 'the first start before damaging the report file',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${damaged}:on:${titan.id}`,
      ),
    })
    await switchAway({
      titan,
      active: false,
    })
    await until({
      what: 'the first completed period with a delivered end',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${damaged}:off:${titan.id}`,
      ),
    })
    const earlier = (await switchAway({
      titan,
      active: true,
    })).period.id
    await until({
      what: 'the earlier start',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${earlier}:on:${titan.id}`,
      ),
    })
    await switchAway({
      titan,
      active: false,
    })
    await until({
      what: 'the earlier end',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${earlier}:off:${titan.id}`,
      ),
    })
    const lost = (await switchAway({
      titan,
      active: true,
    })).period.id
    await until({
      what: 'the start that needs its final notice',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${lost}:on:${titan.id}`,
      ),
    })
    let current = ''
    const { files } = nativeHome()
    const change = files.change
    const rejected = new Set<string>()
    const failure = vi.spyOn(
      files,
      'change',
    ).mockImplementation(async ({ decide }) => {
      const batch = decide({ read: files.read })

      for (const row of batch) {
        if (row.titan !== titan.id) {
          continue
        }

        for (const period of [
          damaged,
          earlier,
          current,
          lost,
        ]) {
          const expected = period === lost ? `hypnos:${lost}:off:` : `hypnos:${period}:summary:`

          if (row.facts.some(fact => fact.id.startsWith(expected))) {
            rejected.add(period)
            throw Object.assign(
              new Error('Synthetic queue write failure'),
              { code: 'EIO' },
            )
          }
        }
      }

      return change({ decide: () => batch })
    })
    onTestFinished(() => {
      failure.mockRestore()
    })
    await switchAway({
      titan,
      active: false,
    })
    await until({
      what: 'the final queue write to fail',
      check: () => rejected.has(lost),
    })
    current = (await switchAway({
      titan,
      active: true,
    })).period.id
    await until({
      what: 'the next start',
      check: () => Object.hasOwn(
        ids(),
        `hypnos:${current}:on:${titan.id}`,
      ),
    })

    for (const period of [
      damaged,
      earlier,
      current,
    ]) {
      expect((await titan.owner({
        args: [
          'hypnos',
          '--result',
          'Still open',
          '--period',
          period,
        ],
      })).saved).toBe(true)
    }

    await until({
      what: 'the end notice and all three report queue submissions to fail',
      check: () => rejected.size === 4,
    })
    const { source } = await readAway({
      titan,
      period: damaged,
    })
    const folder = periodFolder({
      titanId: titan.id,
      periodId: damaged,
    })
    const records = join(
      folder,
      'records.log',
    )
    const lookup = failureAt === 'directory lookup'
    const path = lookup ? folder : records

    const restoreReport = () => {
      if (existsSync(`${path}.held`)) {
        removeScratch({ path })
        fs.renameSync(
          `${path}.held`,
          path,
        )
      }
    }

    onTestFinished(restoreReport)
    await app.restart({
      restored: titan,
      whileStopped: () => {
        failure.mockRestore()
        fs.renameSync(
          path,
          `${path}.held`,
        )

        if (lookup) {
          writeFileSync(
            path,
            'The period directory is unavailable',
          )
        } else {
          mkdirSync(path)
        }

        expect(existsSync(records)).toBe(!lookup)
      },
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--summary',
        '--period',
        damaged,
      ],
    })

    await until({
      what: 'the missed final notice for an older period',
      check: () => pendingSummaries({
        titan,
        period: lost,
      }).length === 1,
    })

    for (const period of [
      earlier,
      current,
    ]) {
      const read = await readAway({
        titan,
        period,
      })
      expect(read.reports).toHaveLength(1)
      const fresh = () => pendingSummaries({
        titan,
        period,
      }).filter(note => note.episode?.includes(read.source))
      await until({
        what: 'the missing update to reach the normal durable queue',
        check: () => fresh().length === 1,
      })
      expect(pendingSummaries({
        titan,
        period,
      })).toHaveLength(1)
    }

    const recoveredIds = () => Object.keys(ids()).filter(id =>
      id.startsWith(`hypnos:${earlier}:summary:`) || id.startsWith(`hypnos:${lost}:off:`))
    const recovered = recoveredIds()
    expect(recovered).toHaveLength(2)
    const updates = () => Object.keys(ids()).filter(id => id.startsWith(`hypnos:${damaged}:summary:`))
    expect(updates()).toHaveLength(0)
    restoreReport()
    await hypnos().checkDue()
    await until({
      what: 'the formerly inaccessible report to receive its own update without a restart',
      check: () => pendingSummaries({
        titan,
        period: damaged,
      })
        .some(note => note.episode?.includes(source)),
    })
    await hypnos().checkDue()
    await backgroundStarted()
    expect(updates()).toHaveLength(1)
    expect(recoveredIds()).toEqual(recovered)
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'only owner replies and withdrawals resolving a recorded question change the bounded wait history',
  async () => {
    const titan = await app.titan()
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Pending export',
      ],
    })
    await switchAway({
      titan,
      active: true,
    })
    const ask = ({ text }: { text: string }) => askOwner({
      titan,
      task,
      text,
    })
    const cancel = ({ message }: { message: string }) => withdrawQuestion({
      titan,
      message,
    })
    const reply = () => answerTitan({
      titan,
      task,
    })
    const first = await ask({ text: 'Proceed?' })
    const waiting = await readAway({ titan })
    await cancel({ message: first.message })
    const withdrawn = await readAway({ titan })
    expect(withdrawn.source).not.toBe(waiting.source)
    expect(withdrawn.facts.at(-1)).toMatchObject({
      kind: 'wait',
      taskId: task,
      text: expect.stringMatching(/withdrawn/i),
    })
    await ask({ text: 'Send now?' })
    await reply()
    const answered = await readAway({ titan })
    expect(answered.facts.at(-1)).toMatchObject({
      kind: 'wait',
      taskId: task,
      text: expect.stringMatching(/answered/i),
    })
    await reply()
    expect((await readAway({ titan })).source).toBe(answered.source)
    const last = await ask({ text: 'Ready?' })
    await switchAway({
      titan,
      active: false,
    })
    const ended = await readAway({ titan })
    await cancel({ message: last.message })
    expect((await readAway({ titan })).source).toBe(ended.source)
  },
)

test(
  'a question from before Away stays open when a later one on its task is withdrawn, until the owner answers that task',
  async () => {
    const titan = await app.titan()
    const create = async ({ title }: { title: string }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        title,
      ],
    })).card.id as string
    const task = await create({ title: 'Export choice' })
    const unrelated = await create({ title: 'Separate cleanup' })
    await askOwner({
      titan,
      task,
      text: 'Which format?',
    })
    const later = await askOwner({
      titan,
      task,
      text: 'Which folder?',
    })
    await switchAway({
      titan,
      active: true,
    })
    expect(await waitsIn({ titan })).toEqual([])
    await withdrawQuestion({
      titan,
      message: later.message,
    })
    const withdrawn = {
      taskId: task,
      text: expect.stringMatching(/withdrawn/i),
    }
    expect(await waitsIn({ titan })).toMatchObject([withdrawn])
    await answerTitan({
      titan,
      task: unrelated,
    })
    expect(await waitsIn({ titan })).toMatchObject([withdrawn])
    await answerTitan({
      titan,
      task,
    })
    const resolved = [
      withdrawn,
      {
        taskId: task,
        titanId: titan.id,
        text: expect.stringMatching(/answered/i),
      },
    ]
    expect(await waitsIn({ titan })).toMatchObject(resolved)
    await answerTitan({
      titan,
      task,
    })
    expect(await waitsIn({ titan })).toMatchObject(resolved)
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'only an owner reply to a waiting worker is an answer, also when the worker asked before Away',
  async () => {
    const titan = await app.titan()
    await titan.startTask({ key: 'worker-question' })
    const { id } = await titan.task({ key: 'worker-question' })
    const say = ({ line }: { line: string }) => workerLine({
      titan,
      key: id,
      line,
    })
    const send = ({
      text,
      actor,
    }: {
      text: string
      actor?: string
    }) => instructWorker({
      titan,
      task: id,
      text,
      actor,
    })
    const answered = {
      taskId: id,
      text: expect.stringMatching(/answered/i),
    }
    const asked = ({ text }: { text: string }) => ({
      taskId: id,
      text: expect.stringContaining(text),
    })
    await say({ line: 'needs-you: Which contract?' })
    await switchAway({
      titan,
      active: true,
    })
    await say({ line: 'note: Independent work finished' })
    expect(await waitsIn({ titan })).toEqual([])
    await send({ text: 'Use the saved contract' })
    expect(await waitsIn({ titan })).toMatchObject([answered])
    await send({ text: 'Also check the dates' })
    expect(await waitsIn({ titan })).toMatchObject([answered])
    await say({ line: 'needs-you: Which region?' })
    await send({
      text: 'Use the default region',
      actor: 'titan',
    })
    await send({ text: 'Keep the notes short' })
    expect(await waitsIn({ titan })).toMatchObject([
      answered,
      asked({ text: 'Which region?' }),
    ])
    await say({ line: 'needs-you: Which date?' })
    await switchAway({
      titan,
      active: false,
    })
    await send({ text: 'Use the first of the month' })
    expect(await waitsIn({ titan })).toMatchObject([
      answered,
      asked({ text: 'Which region?' }),
      asked({ text: 'Which date?' }),
    ])
  },
)

test(
  'an answer after a move belongs to the Titan that holds the task, not the one that asked before Away',
  async () => {
    const titan = await app.titan()
    const other = await app.titan()
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Moved export',
      ],
    })
    await askOwner({
      titan,
      task,
      text: 'Which format?',
    })
    await titan.owner({
      args: [
        'task',
        'move',
        task,
        '--to-titan',
        other.id,
      ],
    })
    await switchAway({
      titan,
      active: true,
    })
    await answerTitan({
      titan: other,
      task,
    })
    const answered = [
      {
        taskId: task,
        titanId: other.id,
        title: 'Moved export',
        text: expect.stringMatching(/answered/i),
      },
    ]
    expect(await waitsIn({ titan: other })).toMatchObject(answered)
    expect(await waitsIn({ titan })).toEqual([])
    await app.restart({ restored: other })
    expect(await waitsIn({ titan: other })).toMatchObject(answered)
    expect(await waitsIn({ titan })).toEqual([])
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'editing the title of an already merged pull request does not record another merge',
  async () => {
    const titan = await app.titan()
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Review',
      ],
    })
    const url = 'https://github.com/o/native/pull/83'
    const link = ({ title }: { title: string }) => titan.owner({
      args: [
        'link',
        task,
        '--url',
        url,
        '--state',
        'merged',
        '--title',
        title,
      ],
    })
    await link({ title: 'Already merged' })
    await switchAway({
      titan,
      active: true,
    })
    await link({ title: 'Revised description' })
    const { facts } = await readAway({ titan })
    expect(facts).toContainEqual(expect.objectContaining({
      kind: 'link',
      url,
      text: 'Revised description',
    }))
    expect(facts).not.toContainEqual(expect.objectContaining({
      kind: 'merge',
      url,
    }))
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'a pull request confirmed during Away with earlier provider merge proof is a link confirmation',
  async () => {
    const titan = await app.titan()
    const github = titan.folder({ name: 'prior-merge' })
    const repo = join(
      github,
      'o',
      'prior',
    )
    mkdirSync(
      repo,
      { recursive: true },
    )
    const url = 'https://github.com/o/prior/pull/84'
    const mergedAt = '2000-01-01T00:00:00Z'
    writeRecord({
      file: join(
        repo,
        '84.json',
      ),
      content: JSON.stringify({
        state: 'merged',
        mergedAt,
        head: 'e'.repeat(40),
        title: 'Previous export',
      }),
    })
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    for (const [
      name,
      value,
    ] of Object.entries({
        ...fakeGithubTools({ answers: 'gh-answers.mjs' }),
        OTHRYS_FAKE_GITHUB: github,
      })) {
      vi.stubEnv(
        name,
        value,
      )
    }

    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Check historical merge',
      ],
    })
    const { period } = await switchAway({
      titan,
      active: true,
    })
    await titan.owner({
      args: [
        'link',
        task,
        '--url',
        url,
      ],
    })
    const proof = await until({
      what: 'the native pull request follower to persist the provider merge proof',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]?.links
        .find(link => link.url === url)?.mergeProof,
    })
    expect(proof.mergedAt).toBe(mergedAt)
    expect(Date.parse(proof.confirmedAt)).toBeGreaterThanOrEqual(Date.parse(period.startedAt))
    await switchAway({
      titan,
      active: false,
    })
    const { facts } = await readAway({ titan })
    expect(facts).toContainEqual(expect.objectContaining({
      kind: 'link',
      taskId: task,
      url,
      text: expect.stringContaining(mergedAt),
    }))
    expect(facts).not.toContainEqual(expect.objectContaining({
      kind: 'merge',
      url,
    }))
  },
)

test(
  'queuing a failure notice does not import a prior schedule run or duplicate a new one',
  async () => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const id = randomUUID()
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          enabled: true,
          title: 'Reminder for export',
          when: {
            kind: 'once',
            at: '2099-01-01T00:00:00.000Z',
          },
          action: {
            kind: 'reminder',
            text: 'Read export',
          },
        }),
      ],
    })
    const { period } = await switchAway({
      titan,
      active: true,
    })
    const empty = await readAway({ titan })

    const fail = async ({ at }: { at: string }) => {
      const run = {
        id: randomUUID(),
        scheduleId: id,
        dueAt: at,
        recordedAt: at,
        late: false,
        status: 'failed' as const,
        detail: 'Missing dispatch',
      }

      for (const status of [
        'pending',
        'failed',
      ] as const) {
        recordSchedule({
          saved: scheduleById({ id }),
          actor: 'othrys',
          now: Date.parse(at),
          change: {
            t: 'schedule.run',
            run: {
              ...run,
              status,
            },
          },
        })
      }

      await queueScheduleNotices({
        titanId: titan.id,
        closed: () => false,
      })
      expect(scheduleById({ id }).runs.find(item => item.id === run.id)?.noticeQueued).toBe(true)
    }

    await fail({ at: new Date(Date.parse(period.startedAt) - 1000).toISOString() })
    expect((await readAway({ titan })).source).toBe(empty.source)
    await backgroundStarted()
    expect(pendingSummaries({
      titan,
      period: period.id,
    })).toHaveLength(0)
    await fail({ at: period.startedAt })
    const { facts } = await readAway({ titan })
    expect(facts.filter((fact: { kind: string }) => fact.kind === 'schedule')).toMatchObject([
      { text: expect.stringContaining('pending') },
      { text: expect.stringContaining('failed') },
    ])
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'damage in older schedule history leaves the summary readable with a warning',
  async () => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const id = randomUUID()
    await titan.owner({
      args: [
        'schedule',
        '--id',
        id,
        '--save',
        JSON.stringify({
          enabled: true,
          title: 'Damaged reminder',
          when: {
            kind: 'once',
            at: '2099-01-01T00:00:00.000Z',
          },
          action: {
            kind: 'reminder',
            text: 'Read export',
          },
        }),
      ],
    })
    await switchAway({
      titan,
      active: true,
    })
    const path = join(
      scheduleById({ id }).folder,
      'schedule.log',
    )
    const original = readFileSync(
      path,
      'utf8',
    )
    onTestFinished(() => writeFileSync(
      path,
      original,
    ))
    writeFileSync(
      path,
      `x${original.slice(1)}`,
    )
    expect(scheduleById({ id }).issue).toBeUndefined()
    await titan.owner({
      args: [
        'hypnos',
        '--result',
        'Export checked',
      ],
    })
    const read = await readAway({ titan })
    expect(read.warnings).toContainEqual(expect.stringContaining(id))
    expect(read.reports).toMatchObject([{ summary: 'Export checked' }])
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'a saved outcome invalidates the summary while the mounted Titan still has the old card',
  async () => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export',
      ],
    })
    const { period } = await switchAway({
      titan,
      active: true,
    })
    const home = nativeHome()
    const held = home.read({ titan: titan.id })
    await until({
      what: 'the start notice',
      check: () => Object.hasOwn(
        held.state.eventIds,
        `hypnos:${period.id}:on:${titan.id}`,
      ),
    })
    await backgroundStarted()
    await hypnos().checkDue()
    const original = await readAway({ titan })
    expect(original.behind).toBe(false)

    const eventId = randomUUID()
    const { files } = home
    const change = files.change
    let duringWrite: Awaited<ReturnType<typeof readAway>> | undefined
    const delayed = vi.spyOn(
      files,
      'change',
    ).mockImplementation(async ({ decide }) => {
      const saved = await change({ decide })

      if (saved.some(receipt => receipt.id === eventId)) {
        const before = hypnos().pages().revision
        held.changed()
        await until({
          what: 'Hypnos to invalidate the open summary before the card catches up',
          check: () => hypnos().pages().revision > before,
        })
        duringWrite = await readAway({ titan })
        expect(held.state.cards[task]?.outcome).toBeUndefined()
      }

      return saved
    })

    try {
      await titan.owner({
        args: [
          'outcome',
          task,
          'done',
          '--note',
          'Export delivered',
          '--event-id',
          eventId,
        ],
      })
    } finally {
      delayed.mockRestore()
    }

    const current = await readAway({ titan })
    expect(duringWrite).toMatchObject({
      source: current.source,
      behind: true,
      facts: [
        {
          taskId: task,
          kind: 'outcome',
          text: expect.stringContaining('Export delivered'),
        },
      ],
    })
    expect(current.source).not.toBe(original.source)
    expect(current.behind).toBe(true)
    await until({
      what: 'the ordinary update for the outcome read during reload',
      check: () => pendingSummaries({
        titan,
        period: period.id,
      }).some(note => note.episode?.includes(current.source)),
    })
    await switchAway({
      titan,
      active: false,
    })
  },
)

test(
  'a fact saved while the switch is uncertain requests its summary once the switch is confirmed',
  async () => {
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    const { card: { id: task } } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export during recovery',
      ],
    })
    const start = [
      'hypnos',
      '--start',
      '--event-id',
      'uncertain-facts',
    ]
    const { period } = await titan.owner({ args: start })
    await until({
      what: 'the start notice',
      check: () => Object.hasOwn(
        loadTitan({ titanId: titan.id }).state.eventIds,
        `hypnos:${period.id}:on:${titan.id}`,
      ),
    })
    const pending = () => pendingSummaries({
      titan,
      period: period.id,
    })
    const restore = failDirectorySync({ dir: logPath() })
    await titan.ownerRefused({ args: start })
    expect(hypnos().pages().available).toBe(false)
    await titan.owner({
      args: [
        'link',
        task,
        '--url',
        'https://github.com/o/native/pull/85',
        '--state',
        'merged',
        '--title',
        'Export merged',
      ],
    })
    await backgroundStarted()
    expect(pending()).toEqual([])
    restore()
    await hypnos().checkDue()
    await until({
      what: 'the update for the fact saved during the uncertain switch',
      check: () => pending().length === 1,
    })
    await switchAway({
      titan,
      active: false,
    })
  },
)

test.each([
  { retainedMarker: false },
  { retainedMarker: true },
])(
  'restoring missing task days invalidates fallback prose and requests an update (retained marker $retainedMarker)',
  async ({ retainedMarker }) => {
    const titan = await app.titan()
    const { period } = await switchAway({
      titan,
      active: true,
    })
    await titan.startTask({ key: 'recovered-run' })
    const { id } = await titan.task({ key: 'recovered-run' })
    const spans = async () => (await readAway({ titan })).facts.filter((fact: {
      taskId: string
      to?: string
    }) => fact.taskId === id && fact.to)
    const original = await until({
      what: 'the saved run',
      check: async () => {
        const saved = await spans()

        return saved.length > 0 && saved
      },
    })
    await titan.owner({ args: ['pause'] })
    await daysFilled()
    const ran = join(
      othrysHome(),
      'ran',
    )
    const marker = join(
      ran,
      'filled',
    )
    useFakeClock({
      now: original[0].to,
      dateOnly: true,
    })
    await app.restart({
      restored: titan,
      calmAfterStartMs: 1000,
      whileStopped: () => {
        if (retainedMarker) {
          for (const day of readdirSync(ran).filter(name => name.endsWith('.jsonl'))) {
            removeScratch({
              path: join(
                ran,
                day,
              ),
            })
          }

          expect(existsSync(marker)).toBe(true)
        } else {
          removeScratch({ path: ran })
        }
      },
    })
    const fallback = await readAway({ titan })
    expect(await spans()).toEqual([])
    await titan.owner({
      args: summaryArgs({
        id: 'fallback',
        body: 'Waiting for the export history',
        periodId: period.id,
        source: fallback.source,
        revision: 0,
      }),
    })
    const before = hypnos().pages().revision
    const queued = new Set(Object.keys(loadTitan({ titanId: titan.id }).state.eventIds))
    vi.useRealTimers()
    await until({
      what: 'the native run history to repair',
      check: async () => (await spans()).length > 0,
    })
    const repaired = await readAway({ titan })
    expect(repaired.source).not.toBe(fallback.source)
    expect(repaired.behind).toBe(true)
    expect(await spans()).toEqual(original)
    await until({
      what: 'the repair to invalidate and request an ordinary summary update',
      check: () => hypnos().pages().revision > before && pendingSummaries({
        titan,
        period: period.id,
      }).some(note => note.episode?.includes(repaired.source) && !queued.has(note.episode)),
    })
    await switchAway({
      titan,
      active: false,
    })
  },
)

function watchScratchFacts() {
  const changed = vi.fn()
  const closing = new AbortController()
  watchFactChanges({
    changed,
    titansChanged: vi.fn(),
    closing: closing.signal,
  })
  const stop = () => closing.abort()
  onTestFinished(stop)

  return {
    changed,
    stop,
  }
}

test(
  'task and schedule listeners stay in their scratch home and stop on abort even with matching Titan IDs',
  async () => {
    const titan = await app.titan()
    const original = othrysHome()
    const other = join(
      original,
      'isolated-second-home',
    )
    const service = hypnos()
    fs.cpSync(
      join(
        original,
        'titans',
        titan.id,
      ),
      join(
        other,
        'titans',
        titan.id,
      ),
      { recursive: true },
    )
    fs.copyFileSync(
      join(
        original,
        'settings.json',
      ),
      join(
        other,
        'settings.json',
      ),
    )
    const { period } = await switchAway({
      titan,
      active: true,
    })
    await until({
      what: 'the local start notice',
      check: () => Object.hasOwn(
        loadTitan({ titanId: titan.id }).state.eventIds,
        `hypnos:${period.id}:on:${titan.id}`,
      ),
    })
    let second: Awaited<ReturnType<typeof createHypnos>> | undefined
    const local = watchScratchFacts()
    let remote: ReturnType<typeof watchScratchFacts>

    try {
      service.factsChanged({ titanId: titan.id })
      process.env.OTHRYS_HOME = other
      second = await createHypnos({ keepAwake: runtime.hypnosKeepAwake })
      remote = watchScratchFacts()
      const foreign = await second.change({
        titanId: titan.id,
        enabled: true,
        meta: {
          actor: 'cli',
          at: period.startedAt,
        },
      })
      expect(foreign.available).toBe(true)
      await second.report({
        titanId: titan.id,
        meta: {
          actor: 'cli',
          at: period.startedAt,
        },
        report: {
          kind: 'result',
          summary: 'Other home',
        },
      })
      saveSchedule({
        actor: 'cli',
        now: Date.parse(period.startedAt),
        input: {
          id: randomUUID(),
          titanId: titan.id,
          title: 'Only in this scratch home',
          enabled: true,
          when: {
            kind: 'once',
            at: '2099-01-01T00:00:00.000Z',
          },
          action: {
            kind: 'reminder',
            text: 'Check export',
          },
        },
      })
      schedulesChanged()
      await backgroundStarted()
      await withWriter({
        titanId: titan.id,
        fn: () => true,
      })
      const ids = Object.keys(loadTitan({ titanId: titan.id }).state.eventIds)
      expect(ids.some(id => id.includes(period.id))).toBe(false)
      expect(remote.changed).toHaveBeenCalledWith({})
      expect(local.changed).not.toHaveBeenCalled()
      remote.changed.mockClear()
    } finally {
      await second?.close()
      process.env.OTHRYS_HOME = original
    }

    expect((await readAway({ titan })).reports).toEqual([])
    schedulesChanged()
    expect(local.changed).toHaveBeenCalledWith({})
    await titan.startTask({ key: 'listener-running' })
    await until({
      what: 'the active task listener to receive its home’s transition',
      check: () => local.changed.mock.calls.some(([change]) => change.titanId === titan.id),
    })
    expect(remote.changed).not.toHaveBeenCalled()
    local.stop()
    local.changed.mockClear()
    const witness = watchScratchFacts()
    schedulesChanged()
    expect(witness.changed).toHaveBeenCalledWith({})
    await titan.startTask({ key: 'listener-stopped' })
    await until({
      what: 'another native transition after aborting the listener',
      check: () => witness.changed.mock.calls.some(([change]) => change.titanId === titan.id),
    })
    expect(local.changed).not.toHaveBeenCalled()
    expect(remote.changed).not.toHaveBeenCalled()
    remote.stop()

    try {
      process.env.OTHRYS_HOME = other
      schedulesChanged()
      expect(remote.changed).not.toHaveBeenCalled()
    } finally {
      process.env.OTHRYS_HOME = original
    }

    await switchAway({
      titan,
      active: false,
    })
  },
)
