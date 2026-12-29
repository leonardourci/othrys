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
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'
import { workerLine } from '../setup/worker-log.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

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
        .filter(text => text.includes('Update the summary') && text.includes(period.id))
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

test(
  'an unreported running task keeps a stable source until Stop closes its native span and invalidates the saved wording',
  async () => {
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
    const { task } = await titan.owner({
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
    const before = hypnos().pages().revision
    await titan.owner({
      args: [
        'task',
        'stop',
        task,
      ],
    })
    const stopped = await until({
      what: 'the closed native turn and an invalidation after Stop',
      check: async () => {
        const receipt = await read()

        return hypnos().pages().revision > before && receipt.facts.some((fact: {
          taskId: string
          to?: string
        }) => fact.taskId === task && fact.to) && receipt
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
