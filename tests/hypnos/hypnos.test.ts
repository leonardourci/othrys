// Runs for: apps/server/hypnos, apps/server/app, apps/server/cli, apps/server/memory, apps/server/titan, apps/server/workers
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { hypnos } from '#hypnos/hypnos.service.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let app: Othrys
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

beforeAll(async () => app = await startOthrys(runtime))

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
    await app.restart({
      ...runtime,
      restored: titan,
    })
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
    await app.restart({
      ...runtime,
      restored: titan,
    })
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
    const files = readdirSync(join(
      othrysHome(),
      'hypnos',
    )).filter(name => name.startsWith('mode.log.unreadable-'))
    expect(files).toHaveLength(1)
    expect(readFileSync(
      join(
        othrysHome(),
        'hypnos',
        files[0]!,
      ),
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
    const child = inhibitor.records().findLast(record => record.event === 'started')!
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
    expect(received().slice(before)
      .join('\n')).toContain('Other project: ask before a release')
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
