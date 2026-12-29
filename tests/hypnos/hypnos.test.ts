// Runs for: apps/server/hypnos, apps/server/tasks, apps/server/memory, apps/server/titan, apps/server/workers, apps/server/app, apps/server/cli
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { notify } from '#notifications/notifications.service.ts'
import { readNotifications } from '#notifications/files.ts'
import { fakeInhibitor } from '../setup/fake-inhibitor.ts'
import { memoryFiles, memoryPath, nightRulesFile } from '#memory/files.ts'
import { hypnos as nightService } from '#hypnos/hypnos.service.ts'
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { buildBaselineServer, runBaselineServer } from '../setup/baseline-server.ts'
import { useFakeClock } from '../setup/clock.ts'
import { workerLine } from '../setup/worker-log.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const NOW = '2030-12-27T22:00:00.000Z'
const WAKE = '2030-12-28T07:30:00.000Z'
const RULES = 'Continue approved work. Leave archive decisions for morning.'
let app: Othrys
let protectionNow = 0
const inhibitor = fakeInhibitor()
const keepAwakeHost = {
  ...inhibitor.options,
  platform: 'darwin' as NodeJS.Platform,
  now: () => protectionNow,
}

beforeAll(async () => {
  const runtime = {
    build: 'synthetic',
    hypnosKeepAwake: keepAwakeHost,
  }
  app = await startOthrys(runtime)
})

const hypnos = async ({
  titan,
  args = [],
}: {
  titan: Titan
  args?: string[]
}) =>
  (await titan.owner({
    args: [
      'hypnos',
      ...args,
    ],
  }))

const nightFolders = () => !existsSync(join(
  othrysHome(),
  'hypnos',
)) ? [] : readdirSync(
    join(
      othrysHome(),
      'hypnos',
    ),
    { withFileTypes: true },
  )
    .filter(entry => entry.isDirectory() && /^\d{4}-/.test(entry.name))
    .map(entry => entry.name)

const settingsText = () => readFileSync(
  join(
    othrysHome(),
    'settings.json',
  ),
  'utf8',
)

test(
  'night rules stay out of ordinary memory and settings, and activation snapshots them',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const before = settingsText()
    const saved = await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    expect(readFileSync(
      saved.rulesFile,
      'utf8',
    )).toBe(RULES)
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--rules',
        'A stale file edit.',
        '--event-id',
        'rules-edit-id',
      ],
    })
    expect(readFileSync(
      saved.rulesFile,
      'utf8',
    )).toBe(RULES)
    expect(memoryFiles().map(file => file.file))
      .not.toContain(nightRulesFile({ titanId: titan.id }))
    expect((await hypnos({ titan })).night).toBeNull()
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--note',
        'Guide first tonight.',
        '--event-id',
        'night-start-snapshot',
      ],
    })
    expect(started.night).toMatchObject({
      startedAt: NOW,
      wakeAt: WAKE,
      rules: RULES,
      note: 'Guide first tonight.',
    })
    writeFileSync(
      saved.rulesFile,
      'Different rules for a later night.',
    )
    expect((await hypnos({ titan })).night.rules).toBe(RULES)
    expect(settingsText()).toBe(before)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'starts and ends race once per Titan and do not affect another Titan',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const first = await app.titan()
    const second = first
    const other = await app.titan()
    await hypnos({
      titan: first,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan: other,
      args: [
        '--rules',
        RULES,
      ],
    })
    const count = nightFolders().length
    const [
      a,
      b,
    ] = await Promise.all([
      hypnos({
        titan: first,
        args: [
          '--start',
          '--wake-at',
          WAKE,
          '--event-id',
          'race-first',
        ],
      }),
      hypnos({
        titan: second,
        args: [
          '--start',
          '--wake-at',
          WAKE,
          '--event-id',
          'race-second',
        ],
      }),
    ])
    expect(a.night.id).toBe(b.night.id)
    expect(nightFolders()).toHaveLength(count + 1)
    const withoutWake = await hypnos({
      titan: second,
      args: ['--start'],
    })
    expect(withoutWake.night).toMatchObject({
      id: a.night.id,
      rules: RULES,
      wakeAt: WAKE,
    })
    await hypnos({
      titan: first,
      args: [
        '--rules',
        '',
      ],
    })
    const afterEmptied = await hypnos({
      titan: second,
      args: ['--start'],
    })
    expect(afterEmptied.rules).toBe('')
    expect(afterEmptied.night).toMatchObject({
      id: a.night.id,
      rules: RULES,
      wakeAt: WAKE,
      instructionVersion: a.night.instructionVersion,
    })
    expect(nightFolders()).toHaveLength(count + 1)
    const separate = await hypnos({
      titan: other,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(separate.night.id).not.toBe(a.night.id)
    await Promise.all([
      hypnos({
        titan: first,
        args: ['--end'],
      }),
      hypnos({
        titan: second,
        args: ['--end'],
      }),
    ])
    expect((await hypnos({ titan: second })).night).toBeNull()
    expect((await hypnos({ titan: other })).night.id).toBe(separate.night.id)
    const log = readFileSync(
      join(
        othrysHome(),
        'hypnos',
        a.night.folder,
        'night.log',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(log.filter(line => line.type === 'started')).toHaveLength(1)
    expect(log.filter(line => line.type === 'ended')).toHaveLength(1)
    await hypnos({
      titan: other,
      args: ['--end'],
    })
  },
)

test(
  'restart reconstructs an overdue night without a projection and offers its last wake time',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const folder = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
    )
    await app.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(
          join(
            folder,
            'night.json',
          ),
          { force: true },
        )
        writeFileSync(
          join(
            folder,
            'runtime.json',
          ),
          '{torn',
        )
        clock.set({ at: '2030-12-28T08:00:00.000Z' })
      },
    })
    const recovered = await hypnos({ titan })
    expect(recovered.night).toBeNull()
    expect(recovered.lastNight).toMatchObject({
      id: started.night.id,
      endedAt: '2030-12-28T08:00:00.000Z',
      endReason: 'wake time',
    })
    expect(recovered.suggestedWakeTime).toBe('07:30')
    expect(JSON.parse(readFileSync(
      join(
        folder,
        'night.json',
      ),
      'utf8',
    )).id).toBe(started.night.id)
  },
)

test(
  'the present server works beside saved nights and the feature server recovers them afterwards',
  async () => {
    const cli = await buildBaselineServer()
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await titan.owner({ args: ['pause'] })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    const report = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--decision',
        'Keep the synthetic draft',
        '--why',
        'Review remains open',
        '--effect',
        'No merge',
        '--event-id',
        'rollback-decision',
      ],
    })
    const recordsPath = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'records.log',
    )
    const recordsBefore = readFileSync(
      recordsPath,
      'utf8',
    )
    const notification = {
      titanId: titan.id,
      id: randomUUID(),
      title: 'Synthetic saved result',
      body: 'A made-up result across a rollback.',
      source: 'agent' as const,
      target: {
        kind: 'schedule' as const,
        id: randomUUID(),
      },
    }
    expect(await notify(notification)).toMatchObject({ status: 'queued' })
    const log = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.log',
    )
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        const before = readFileSync(
          log,
          'utf8',
        )
        await runBaselineServer({
          cli,
          titanId: titan.id,
        })
        expect(readFileSync(
          log,
          'utf8',
        )).toBe(before)
        expect(readFileSync(
          recordsPath,
          'utf8',
        )).toBe(recordsBefore)
        clock.set({ at: '2030-12-28T08:00:00.000Z' })
      },
    })
    const recovered = await hypnos({ titan })
    expect(recovered.night).toBeNull()
    expect(recovered.lastNight.id).toBe(started.night.id)
    expect(readNotifications()?.notices[notification.id]?.id).toBe(notification.id)
    expect((await titan.task({ key: 'baseline-night' })).title).toBe('Created by the baseline server')
    const caught = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(caught.decisions.map((item: { id: string }) => item.id)).toContain(report.record.id)
    expect(readFileSync(
      recordsPath,
      'utf8',
    )).toBe(recordsBefore)
  },
)

test(
  'a retry of a coalesced start or end never changes a later night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const first = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'retry-winning-start',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'retry-coalesced-start',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'retry-winning-end',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'retry-coalesced-end',
      ],
    })
    expect((await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'retry-coalesced-start',
      ],
    })).night).toBeNull()
    const next = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'retry-new-start',
      ],
    })
    expect(next.night.id).not.toBe(first.night.id)
    await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'retry-coalesced-end',
      ],
    })
    expect((await hypnos({ titan })).night.id).toBe(next.night.id)
    await app.restart({ restored: titan })
    expect((await hypnos({ titan })).night.id).toBe(next.night.id)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'Titan and worker inputs receive active night instructions and leave them at wake',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const saved = await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const session = await titan.chat({ text: 'Read the ordinary context.' })
    expect(session.received.join('\n')).not.toContain(RULES)
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    await until({
      what: 'the Titan to receive the active night context',
      check: () => session.received.some(text => text.includes('<othrys-hypnos') && text.includes(RULES)),
    })
    const { worker } = await titan.startTask({ key: 'night-context-worker' })
    expect(worker.received.join('\n')).toContain(RULES)
    const active = await hypnos({ titan })
    expect(worker.received.join('\n')).toContain(`--night ${active.night.id}`)
    expect(worker.received.join('\n')).toContain('--decision')
    writeFileSync(
      saved.rulesFile,
      'Use the updated night rule for the current work.',
    )
    await hypnos({
      titan,
      args: ['--apply-rules'],
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'night-context-worker',
        '--text',
        'Continue with current instructions.',
      ],
    })
    await until({
      what: 'the worker to receive the new instruction version',
      check: () => worker.received.some(text => text.includes('Use the updated night rule for the current work.')),
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'night-context-worker',
        '--text',
        'Continue after waking.',
      ],
    })
    await until({
      what: 'the worker to leave its night instructions',
      check: () => worker.received.some(text => text.includes('Hypnos is not active for this Titan')),
    })
    const fresh = await app.titan()
    const ordinary = await fresh.chat({ text: 'Read the ordinary context after waking.' })
    expect(ordinary.received.join('\n')).not.toContain('Use the updated night rule for the current work.')
  },
)

test(
  'one unreadable night does not erase another Titan’s active night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const healthy = await app.titan()
    const broken = await app.titan()
    await hypnos({
      titan: healthy,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan: broken,
      args: [
        '--rules',
        RULES,
      ],
    })
    const a = await hypnos({
      titan: healthy,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const b = await hypnos({
      titan: broken,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const path = join(
      othrysHome(),
      'hypnos',
      b.night.folder,
      'night.log',
    )
    const log = readFileSync(
      path,
      'utf8',
    )
    await app.restart({
      restored: healthy,
      whileStopped: () => {
        const [
          first,
          ...rest
        ] = log.trim().split('\n')
        writeFileSync(
          path,
          [
            JSON.stringify({
              ...JSON.parse(first),
              v: 99,
            }),
            ...rest,
          ].join('\n') + '\n',
        )
      },
    })
    expect((await hypnos({ titan: healthy })).night.id).toBe(a.night.id)
    const session = await healthy.chat({ text: 'Continue the known active night.' })
    expect(session.received.join('\n')).toContain(RULES)
    await broken.ownerRefused({ args: ['hypnos'] })
    await app.restart({
      restored: healthy,
      whileStopped: () => writeFileSync(
        path,
        log,
      ),
    })
    await hypnos({
      titan: healthy,
      args: ['--end'],
    })
    await hypnos({
      titan: broken,
      args: ['--end'],
    })
  },
)

test(
  'a saved night notice waits for a paused Titan and survives restart',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const other = await app.titan()
    await titan.owner({ args: ['pause'] })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan: other,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'queued-night-start',
      ],
    })
    const log = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.log',
    )
    await until({
      what: 'the night notice to enter the durable Titan wake queue',
      check: () => readFileSync(
        log,
        'utf8',
      ).split('\n')
        .filter(Boolean)
        .some(line => JSON.parse(line).type === 'notice-queued'),
    })
    const independent = await hypnos({
      titan: other,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(independent.night).not.toBeNull()
    await app.restart({ restored: titan })
    await titan.owner({ args: ['resume'] })
    const session = await titan.agent({
      titan: true,
      received: true,
    })
    expect(session.received.join('\n')).toContain(RULES)
    expect(session.received.join('\n')).toContain('Hypnos is active')
    const notices = readFileSync(
      log,
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
      .filter(event => event.type === 'notice-queued' && event.titanId === titan.id)
    expect(notices).toHaveLength(1)
    await hypnos({
      titan,
      args: ['--end'],
    })
    await hypnos({
      titan: other,
      args: ['--end'],
    })
  },
)

test(
  'refused night actions change nothing and a note edit versions the instructions',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const folders = nightFolders()
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--start',
        '--wake-at',
        '2030-12-28T07:30:00',
      ],
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--start',
        '--wake-at',
        '2030-12-27T21:00:00.000Z',
      ],
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--end',
      ],
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--apply-rules',
      ],
    })
    expect((await hypnos({ titan })).lastNight).toBeNull()
    expect(nightFolders()).toEqual(folders)
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const noted = await hypnos({
      titan,
      args: [
        '--note',
        'Only the guide.',
      ],
    })
    expect(noted.night).toMatchObject({
      note: 'Only the guide.',
      rules: RULES,
      instructionVersion: 2,
    })
    const cleared = await hypnos({
      titan,
      args: [
        '--note',
        '',
      ],
    })
    expect(cleared.night).toMatchObject({
      note: '',
      instructionVersion: 3,
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'a live wake edit versions the night, reaches agents, survives restart and replaces the old timer',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const initial = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const nextWake = '2030-12-28T08:30:00.000Z'
    const changed = await hypnos({
      titan,
      args: [
        '--wake-at',
        nextWake,
        '--event-id',
        'wake-edit',
      ],
    })
    expect(changed.night).toMatchObject({
      id: initial.night.id,
      wakeAt: nextWake,
      instructionVersion: 2,
    })
    await hypnos({
      titan,
      args: [
        '--wake-at',
        '2030-12-28T09:30:00.000Z',
        '--event-id',
        'wake-edit',
      ],
    })
    expect((await hypnos({ titan })).night.wakeAt).toBe(nextWake)
    await until({
      what: 'the Titan to receive the changed wake moment',
      check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id && session.received.some(text => text.includes('instructions="2"') && text.includes(nextWake))),
    })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--wake-at',
        '2030-12-27T21:00:00.000Z',
      ],
    })
    expect((await hypnos({ titan })).night.wakeAt).toBe(nextWake)
    await app.restart({
      restored: titan,
      whileStopped: () => {
        clock.set({ at: '2030-12-28T08:00:00.000Z' })
      },
    })
    expect((await hypnos({ titan })).night).toMatchObject({
      id: initial.night.id,
      wakeAt: nextWake,
      instructionVersion: 2,
    })
    clock.set({ at: '2030-12-28T08:30:00.000Z' })
    expect((await hypnos({ titan })).night).toBeNull()
  },
)

test(
  'fresh conversations omit inactive Hypnos text and only a previously active conversation gets its removal',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const session = await titan.chat({ text: 'Ordinary work before any night.' })
    expect(session.received.join('\n')).not.toContain('<othrys-hypnos')
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await until({
      what: 'this conversation to receive its active night',
      check: () => session.received.some(text => text.includes(RULES)),
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
    await until({
      what: 'this conversation to receive its night removal',
      check: () => session.received.some(text => text.includes('Hypnos is not active')),
    })
    const fresh = await app.titan()
    const ordinary = await fresh.chat({ text: 'Ordinary work after someone else’s night.' })
    expect(ordinary.received.join('\n')).not.toContain('<othrys-hypnos')
  },
)

test(
  'restarting keeps an unchanged night projection and repairs a different projection',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const path = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.json',
    )
    const stamp = new Date('2001-01-01T00:00:00.000Z')
    await app.restart({
      restored: titan,
      whileStopped: () => {
        const projection = JSON.parse(readFileSync(
          path,
          'utf8',
        ))
        writeFileSync(
          path,
          JSON.stringify(Object.fromEntries(Object.entries(projection).reverse())),
        )
        utimesSync(
          path,
          stamp,
          stamp,
        )
      },
    })
    expect(statSync(path).mtimeMs).toBe(stamp.getTime())
    await app.restart({
      restored: titan,
      whileStopped: () => writeFileSync(
        path,
        '{}\n',
      ),
    })
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    )).id).toBe(started.night.id)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

async function unreadableNight({
  titan,
  unknown = false,
  folderAt = '2030-12-27-2300',
  older = false,
}: {
  titan: Titan
  unknown?: boolean
  folderAt?: string
  older?: boolean
}) {
  await hypnos({
    titan,
    args: [
      '--rules',
      RULES,
    ],
  })
  const seed = await hypnos({
    titan,
    args: [
      '--start',
      '--wake-at',
      WAKE,
    ],
  })
  await hypnos({
    titan,
    args: ['--end'],
  })
  const folder = `${folderAt}--${randomUUID()}`
  const dir = join(
    othrysHome(),
    'hypnos',
    folder,
  )
  const path = join(
    dir,
    'night.log',
  )
  const first = JSON.parse(readFileSync(
    join(
      othrysHome(),
      'hypnos',
      seed.night.folder,
      'night.log',
    ),
    'utf8',
  ).split('\n')[0]!)
  const text = unknown ? '{unreadable}\n' : `${JSON.stringify({
    ...first,
    v: 99,
    night: {
      ...first.night,
      folder,
      order: first.night.order + (older ? 0 : 1),
    },
  })}\n`
  mkdirSync(
    dir,
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
  onTestFinished(async () => {
    rmSync(
      dir,
      {
        recursive: true,
        force: true,
      },
    )
    await app.restart()
  })

  return {
    folder,
    dir,
    path,
    text,
    seed,
  }
}

test(
  'an explicit start sets aside a damaged possible-current night without editing it',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const broken = await unreadableNight({ titan })
    await app.restart({ restored: titan })
    await titan.ownerRefused({ args: ['hypnos'] })
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--start',
        '--wake-at',
        '2030-12-27T21:00:00.000Z',
      ],
    })
    expect(readFileSync(
      broken.path,
      'utf8',
    )).toBe(broken.text)
    const recovered = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
        '--event-id',
        'reset-start',
      ],
    })
    expect(recovered.night).not.toBeNull()
    expect(recovered.notices.some((notice: { reason: string }) => notice.reason.includes('Set aside') && notice.reason.includes(broken.folder))).toBe(true)
    expect(existsSync(broken.path)).toBe(false)
    expect(readFileSync(
      join(
        othrysHome(),
        'hypnos',
        'set-aside',
        broken.folder,
        'night.log',
      ),
      'utf8',
    )).toBe(broken.text)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'an explicit end clears an unidentified current log and its retry cannot end a later night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const broken = await unreadableNight({
      titan,
      unknown: true,
    })
    await app.restart({ restored: titan })
    await titan.ownerRefused({ args: ['hypnos'] })
    const ended = await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'reset-end',
      ],
    })
    expect(ended.night).toBeNull()
    expect(readFileSync(
      join(
        othrysHome(),
        'hypnos',
        'set-aside',
        broken.folder,
        'night.log',
      ),
      'utf8',
    )).toBe(broken.text)
    const next = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await app.restart({ restored: titan })
    await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'reset-end',
      ],
    })
    expect((await hypnos({ titan })).night.id).toBe(next.night.id)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'obsolete damage is reported once and does not block the latest night or an ordinary Titan',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const old = await unreadableNight({
      titan,
      folderAt: '2030-12-27-2100',
      older: true,
    })
    const ancient = await unreadableNight({
      titan,
      unknown: true,
      folderAt: '2029-01-01-2200',
    })
    clock.set({ at: '2030-12-28T00:00:00.000Z' })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await app.restart({ restored: titan })
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    const ordinary = await app.titan()
    expect((await hypnos({ titan: ordinary })).night).toBeNull()
    await app.restart({ restored: titan })
    await flushLogs()
    const log = readFileSync(
      join(
        othrysHome(),
        'logs',
        '2030-12-28.jsonl',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))

    for (const broken of [
      old,
      ancient,
    ]) {
      expect(log.filter(line => line.operation === 'hypnos.recovery' && line.status === 'ignored' && line.file === broken.path)).toHaveLength(1)
      expect(readFileSync(
        broken.path,
        'utf8',
      )).toBe(broken.text)
    }

    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'a newer damaged night stays uncertain in the same minute or after clock rollback',
  async () => {
    useFakeClock({
      now: '2030-12-27T22:00:15.000Z',
      dateOnly: true,
    })
    const cases = [
      {
        name: 'same-minute',
        folderAt: '2030-12-27-2200',
        omitOrder: false,
      },
      {
        name: 'clock-rollback',
        folderAt: '2030-12-27-2100',
        omitOrder: false,
      },
      {
        name: 'unknown-order',
        folderAt: '2030-12-27-2200',
        omitOrder: true,
      },
    ]

    for (const scenario of cases) {
      const titan = await app.titan()
      const broken = await unreadableNight({
        titan,
        folderAt: scenario.folderAt,
      })

      if (scenario.omitOrder) {
        const record = JSON.parse(broken.text)
        delete record.night.order
        writeFileSync(
          broken.path,
          `${JSON.stringify(record)}\n`,
        )
      }

      await app.restart({ restored: titan })
      await titan.ownerRefused({ args: ['hypnos'] })
      const ended = await hypnos({
        titan,
        args: ['--end'],
      })
      expect(ended.night).toBeNull()
      expect(existsSync(broken.path)).toBe(false)
    }
  },
)

test(
  'a damaged projection cannot discard a readable authoritative night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    const path = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.json',
    )
    await app.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(path)
        mkdirSync(path)
      },
    })
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    const ended = await hypnos({
      titan,
      args: ['--end'],
    })
    expect(ended.night).toBeNull()
    expect(ended.lastNight.id).toBe(started.night.id)
    expect(existsSync(join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.log',
    ))).toBe(true)
    await flushLogs()
    const lines = readFileSync(
      join(
        othrysHome(),
        'logs',
        '2030-12-27.jsonl',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(lines.some(line => line.operation === 'hypnos.projection' && line.file === path)).toBe(true)
    await app.restart({
      restored: titan,
      whileStopped: () => rmSync(
        path,
        { recursive: true },
      ),
    })
    expect(JSON.parse(readFileSync(
      path,
      'utf8',
    )).endedAt).toBe(NOW)
  },
)

test(
  'a recovery end without readable history keeps its retry receipt across a later night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const folder = `2030-12-27-2200--${randomUUID()}`
    const dir = join(
      othrysHome(),
      'hypnos',
      folder,
    )
    mkdirSync(
      dir,
      { recursive: true },
    )
    const text = '{unidentified current night}\n'
    writeFileSync(
      join(
        dir,
        'night.log',
      ),
      text,
    )
    onTestFinished(async () => {
      rmSync(
        dir,
        {
          recursive: true,
          force: true,
        },
      )
      await app.restart()
    })
    await app.restart({ restored: titan })
    expect((await titan.ownerRefused({ args: ['hypnos'] })).code).toBe('VALIDATION_ERROR')
    expect((await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'empty-recovery-end',
      ],
    })).night).toBeNull()
    await app.restart({ restored: titan })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await app.restart({ restored: titan })
    await hypnos({
      titan,
      args: [
        '--end',
        '--event-id',
        'empty-recovery-end',
      ],
    })
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    expect(readFileSync(
      join(
        othrysHome(),
        'hypnos',
        'set-aside',
        folder,
        'night.log',
      ),
      'utf8',
    )).toBe(text)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'only active nights share one owned Mac inhibitor and the last wake releases it',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const first = await app.titan()
    const second = await app.titan()
    await hypnos({
      titan: first,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan: second,
      args: [
        '--rules',
        RULES,
      ],
    })
    const before = inhibitor.records().length
    const initial = await hypnos({
      titan: first,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(initial.keepAwake).toMatchObject({ state: 'active' })
    await until({
      what: 'the owned inhibitor process to start',
      check: () => inhibitor.records().slice(before)
        .find(record => record.event === 'started'),
    })
    const started = inhibitor.records().slice(before)
      .find(record => record.event === 'started')!
    expect(started.args).toEqual([
      '-i',
      '-w',
      String(process.pid),
    ])
    await hypnos({
      titan: second,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(inhibitor.records().slice(before)
      .filter(record => record.event === 'started')).toHaveLength(1)
    await hypnos({
      titan: first,
      args: ['--end'],
    })
    expect((await hypnos({ titan: second })).keepAwake.state).toBe('active')
    expect(inhibitor.records().some(record => record.event === 'stopped' && record.pid === started.pid)).toBe(false)
    await hypnos({
      titan: second,
      args: ['--end'],
    })
    await until({
      what: 'the last wake to release only the owned inhibitor',
      check: () => inhibitor.records().some(record => record.event === 'stopped' && record.pid === started.pid),
    })
    expect((await hypnos({ titan: second })).keepAwake.state).toBe('inactive')
  },
)

test(
  'the fake inhibitor follows its server process even when that process is killed',
  async () => {
    const modulePath = pathToFileURL(join(
      import.meta.dirname,
      '..',
      '..',
      'apps',
      'server',
      'hypnos',
      'keep-awake.ts',
    )).href
    const script = join(
      process.env.TMPDIR!,
      'inhibitor-owner.mjs',
    )
    writeFileSync(
      script,
      `import { createKeepAwake } from ${JSON.stringify(modulePath)};
const lease = createKeepAwake(${JSON.stringify(inhibitor.options)});
await lease.acquire({ nightId: 'synthetic-crash-night' });
console.log('READY');
setInterval(() => {}, 1000);
`,
    )
    const child = spawn(
      process.execPath,
      [
        '--conditions=source',
        script,
      ],
      { env: process.env },
    )
    child.stdin.end()
    let output = ''
    let error = ''
    let exited = false
    const stopped = new Promise<void>(resolve => child.once(
      'exit',
      () => {
        exited = true
        resolve()
      },
    ))
    child.stdout.on(
      'data',
      chunk => output += String(chunk),
    )
    child.stderr.on(
      'data',
      chunk => error += String(chunk),
    )
    onTestFinished(async () => {
      if (!exited) {
        child.kill('SIGKILL')
      }

      await stopped
    })
    await until({
      what: 'the synthetic server to own its fake inhibitor',
      check: () => {
        if (exited) {
          throw new Error(`Inhibitor owner exited: ${error}`)
        }

        return output.includes('READY') && inhibitor.records().some(record => record.event === 'started' && record.watched === child.pid)
      },
    })
    const own = inhibitor.records().findLast(record => record.event === 'started' && record.watched === child.pid)!
    child.kill('SIGKILL')
    await stopped
    await until({
      what: 'the fake inhibitor to exit after its server dies',
      check: () => inhibitor.records().some(record => record.event === 'stopped' && record.pid === own.pid && record.cause === 'watched process exited'),
    })
  },
)

test(
  'unavailable or failed sleep protection never ends the saved night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    keepAwakeHost.platform = 'linux'
    onTestFinished(async () => {
      keepAwakeHost.platform = 'darwin'
      keepAwakeHost.command = inhibitor.options.command
      await app.restart()
    })
    await app.restart({ restored: titan })
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(started.night).not.toBeNull()
    expect(started.keepAwake.state).toBe('unavailable')
    keepAwakeHost.platform = 'darwin'
    keepAwakeHost.command = join(
      process.env.TMPDIR!,
      'missing-inhibitor',
    )
    await app.restart({ restored: titan })
    const failed = await hypnos({ titan })
    expect(failed.night.id).toBe(started.night.id)
    expect(failed.keepAwake.state).toBe('failed')
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'an observation gap is recorded once across downtime and clock rollback invents no gap',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })

    for (const at of [
      '2030-12-27T22:01:01.000Z',
      '2030-12-27T22:02:02.000Z',
    ]) {
      clock.set({ at })
      expect((await hypnos({ titan })).gaps).toEqual([])
    }

    await app.restart({
      restored: titan,
      whileStopped: () => {
        clock.set({ at: '2030-12-27T22:20:00.000Z' })
      },
    })
    const recovered = await hypnos({ titan })
    expect(recovered.night.id).toBe(started.night.id)
    expect(recovered.gaps).toContainEqual({
      from: '2030-12-27T22:02:02.000Z',
      to: '2030-12-27T22:20:00.000Z',
      reason: 'No observations',
    })
    const count = recovered.gaps.length
    await app.restart({ restored: titan })
    expect((await hypnos({ titan })).gaps).toHaveLength(count)
    clock.set({ at: '2030-12-27T22:10:00.000Z' })
    expect((await hypnos({ titan })).gaps).toHaveLength(count)
    await app.restart({
      restored: titan,
      whileStopped: () => {
        rmSync(join(
          othrysHome(),
          'hypnos',
          started.night.folder,
          'runtime.json',
        ))
        clock.set({ at: '2030-12-27T22:30:00.000Z' })
      },
    })
    const unknown = await hypnos({ titan })
    expect(unknown.observationCoverage).toBe('unknown')
    expect(unknown.gaps).toHaveLength(count)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'unexpected inhibitor exit is reported without ending the night',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    await until({
      what: 'the fake inhibitor records its owned PID',
      check: () => inhibitor.records().some(record => record.event === 'started' && record.pid === started.keepAwake.pid),
    })
    process.kill(
      started.keepAwake.pid,
      'SIGTERM',
    )
    await until({
      what: 'unexpected child exit becomes a truthful failed status',
      check: async () => (await hypnos({ titan })).keepAwake.state === 'failed',
    })
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'a later tick retries a dead inhibitor at most once a minute while nights remain active',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    protectionNow = 0
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: titan,
        args: ['--end'],
      })
    })
    await until({
      what: 'the fake inhibitor to record its owned process',
      check: () => inhibitor.records().some(record => record.pid === started.keepAwake.pid && record.event === 'started'),
    })
    const before = inhibitor.records().filter(record => record.event === 'started').length
    process.kill(
      started.keepAwake.pid,
      'SIGTERM',
    )
    await until({
      what: 'failed protection after child exit',
      check: async () => (await hypnos({ titan })).keepAwake.state === 'failed',
    })
    await nightService().checkDue()
    protectionNow = 59_999
    await nightService().checkDue()
    expect((await hypnos({ titan })).keepAwake.state).toBe('failed')
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(before)
    protectionNow = 60_000
    await nightService().checkDue()
    const resumed = await hypnos({ titan })
    expect(resumed.night.id).toBe(started.night.id)
    expect(resumed.keepAwake.state).toBe('active')
    expect(resumed.keepAwake.pid).not.toBe(started.keepAwake.pid)
    await until({
      what: 'one replacement inhibitor',
      check: () => inhibitor.records().filter(record => record.event === 'started').length === before + 1,
    })
    process.kill(
      resumed.keepAwake.pid,
      'SIGTERM',
    )
    await until({
      what: 'replacement exit reported',
      check: async () => (await hypnos({ titan })).keepAwake.state === 'failed',
    })
    await nightService().checkDue()
    protectionNow = 119_999
    await nightService().checkDue()
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(before + 1)
    await hypnos({
      titan,
      args: ['--end'],
    })
    protectionNow = 120_000
    await nightService().checkDue()
    expect((await hypnos({ titan })).keepAwake.state).toBe('inactive')
    expect(inhibitor.records().filter(record => record.event === 'started')).toHaveLength(before + 1)
  },
)

test(
  'explicit decisions and results keep automatic provenance and stable receipts across wake and restart',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: titan,
        args: ['--end'],
      })
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'recorded',
        '--title',
        'Synthetic recorded task',
      ],
    })
    const task = await titan.task({ key: 'recorded' })
    const decision = [
      '--night',
      started.night.id,
      '--task',
      task.id,
      '--decision',
      'Kept the current API',
      '--why',
      'It meets the requested behavior',
      '--effect',
      'No configuration change',
      '--alternatives',
      'Separate service: another process to manage',
      '--event-id',
      'decision-api',
    ]
    const first = await hypnos({
      titan,
      args: decision,
    })
    expect(first).toMatchObject({
      saved: true,
      duplicate: false,
      night: started.night.id,
      gaps: [],
    })
    expect(first.record).toMatchObject({
      id: 'decision-api',
      kind: 'decision',
      taskId: task.id,
      titanId: titan.id,
      instructionVersion: 1,
      at: NOW,
    })
    const completed = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        task.id,
        '--result',
        'Guide updated',
        '--state',
        'done',
        '--proof',
        'https://example.invalid/guide',
        '--event-id',
        'result-guide',
      ],
    })
    expect(completed.gaps).toEqual([])
    const caught = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    const reported = caught.decisions.map((record: { id: string }) => record.id)
    expect(reported).toContain(first.record.id)
    expect(caught.done.some((item: { taskId: string }) => item.taskId === task.id)).toBe(true)
    await hypnos({
      titan,
      args: ['--end'],
    })
    clock.set({ at: '2030-12-28T08:00:00.000Z' })
    await app.restart({ restored: titan })
    const retried = await hypnos({
      titan,
      args: decision,
    })
    expect(retried.duplicate).toBe(true)
    expect(retried.record).toEqual(first.record)
    await titan.ownerRefused({
      args: [
        'hypnos',
        ...decision.map(value => value === 'No configuration change' ? 'A changed claim' : value),
      ],
    })
    const records = readFileSync(
      join(
        othrysHome(),
        'hypnos',
        started.night.folder,
        'records.log',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records.every(record => record.kind === 'decision' || record.kind === 'result')).toBe(true)
    const journal = readFileSync(
      join(
        othrysHome(),
        'hypnos',
        started.night.folder,
        'night.log',
      ),
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(journal.some(record => record.type === 'decision' || record.type === 'result')).toBe(false)
  },
)

test(
  'incomplete results stay open and latest reports respect the task’s native completion',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: titan,
        args: ['--end'],
      })
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'partial',
        '--title',
        'Synthetic partial report',
      ],
    })
    const task = await titan.task({ key: 'partial' })
    const partial = await hypnos({
      titan,
      args: [
        '--task',
        task.id,
        '--decision',
        'Kept the draft for review',
        '--event-id',
        'decision-partial',
      ],
    })
    expect(partial.saved).toBe(true)
    expect(partial.gaps).toEqual(expect.arrayContaining([
      'why',
      'effect',
      'alternatives',
    ]))
    const result = await hypnos({
      titan,
      args: [
        '--task',
        task.id,
        '--result',
        'Still checking the guide',
        '--event-id',
        'result-partial',
      ],
    })
    expect(result.saved).toBe(true)
    expect(result.gaps).toEqual(expect.arrayContaining([
      'proof',
      'state',
    ]))
    const caught = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    const reported = caught.decisions.map((record: { id: string }) => record.id)
    expect(reported).toContain(partial.record.id)
    expect(caught.done.some((item: { taskId: string }) => item.taskId === task.id)).toBe(false)
    expect(caught.recordState).toBe('readable')
    expect(caught.open.map((item: { taskId: string }) => item.taskId)).toContain(task.id)
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--task',
        task.id,
        '--result',
        'Not a supported state',
        '--state',
        'waiting',
      ],
    })
    await hypnos({
      titan,
      args: [
        '--task',
        task.id,
        '--result',
        'Checks finished',
        '--state',
        'done',
        '--proof',
        'Synthetic check output',
        '--event-id',
        'partial-finished',
      ],
    })
    const finished = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(finished.done.map((item: { taskId: string }) => item.taskId)).toContain(task.id)
    expect(finished.open.map((item: { taskId: string }) => item.taskId)).not.toContain(task.id)
    await hypnos({
      titan,
      args: [
        '--task',
        task.id,
        '--result',
        'More review remains',
        '--state',
        'open',
        '--proof',
        'Synthetic review note',
        '--event-id',
        'partial-reopened',
      ],
    })
    const reopened = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(reopened.open.map((item: { taskId: string }) => item.taskId)).toContain(task.id)
    expect(reopened.done.map((item: { taskId: string }) => item.taskId)).not.toContain(task.id)

    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
      ],
    })
    await hypnos({
      titan,
      args: ['--end'],
    })
    clock.set({ at: '2030-12-27T22:10:00.000Z' })
    await titan.owner({
      args: [
        'outcome',
        task.id,
        '--clear',
      ],
    })
    const lateOpen = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        task.id,
        '--result',
        'Reopened after wake',
        '--proof',
        'Native outcome cleared',
        '--event-id',
        'partial-withdrawn-done',
      ],
    })
    expect(lateOpen.gaps).toContain('state')
    const withdrawn = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(withdrawn.open.map((item: { taskId: string }) => item.taskId)).toContain(task.id)
    expect(withdrawn.done.map((item: { taskId: string }) => item.taskId)).not.toContain(task.id)

    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
      ],
    })
    const noState = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--task',
        task.id,
        '--result',
        'Native outcome is saved',
        '--proof',
        'Task outcome',
        '--event-id',
        'partial-native-done',
      ],
    })
    expect(noState.gaps).toContain('state')
    const nativeDone = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(nativeDone.done.map((item: { taskId: string }) => item.taskId)).toContain(task.id)
    expect(nativeDone.open.map((item: { taskId: string }) => item.taskId)).not.toContain(task.id)
  },
)

test(
  'an explicit night accepts a late report after a task moves and the default follows its current Titan',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const original = await app.titan()
    const destination = await app.titan()
    await hypnos({
      titan: original,
      args: [
        '--rules',
        RULES,
      ],
    })
    const first = await hypnos({
      titan: original,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: original,
        args: ['--end'],
      })
    })
    await original.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'travelling',
        '--title',
        'Synthetic moved report',
      ],
    })
    const task = await original.task({ key: 'travelling' })
    await hypnos({
      titan: original,
      args: ['--end'],
    })
    await original.owner({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        destination.id,
      ],
    })
    const late = await hypnos({
      titan: destination,
      args: [
        '--night',
        first.night.id,
        '--task',
        task.id,
        '--result',
        'Finished after wake',
        '--proof',
        'Synthetic local evidence',
        '--event-id',
        'moved-late',
      ],
    })
    expect(late).toMatchObject({
      saved: true,
      night: first.night.id,
    })
    expect(late.record.taskId).toBe(task.id)
    await hypnos({
      titan: destination,
      args: [
        '--rules',
        RULES,
      ],
    })
    const second = await hypnos({
      titan: destination,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: destination,
        args: ['--end'],
      })
    })
    const current = await hypnos({
      titan: original,
      args: [
        '--task',
        task.id,
        '--decision',
        'Review tomorrow',
        '--why',
        'Needs the owner',
        '--effect',
        'No merge tonight',
        '--event-id',
        'moved-current',
      ],
    })
    expect(current.night).toBe(second.night.id)
    await hypnos({
      titan: destination,
      args: ['--end'],
    })
    const latest = await hypnos({
      titan: original,
      args: [
        '--task',
        task.id,
        '--result',
        'Waiting for review',
        '--proof',
        'The task still has its draft',
        '--event-id',
        'moved-latest',
      ],
    })
    expect(latest.night).toBe(second.night.id)
    await original.ownerRefused({
      args: [
        'hypnos',
        '--night',
        first.night.id,
        '--task',
        'task-does-not-exist',
        '--result',
        'Unknown task',
        '--proof',
        'None',
      ],
    })
  },
)

test(
  'catch-up reuses recorded work and owner state across task moves without inventing wrap-ups',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const other = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: titan,
        args: ['--end'],
      })
    })
    clock.set({ at: '2030-12-27T22:01:00.000Z' })
    const { worker } = await titan.startTask({ key: 'night-unreported' })
    const task = await titan.task({ key: 'night-unreported' })
    const held = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Check the synthetic guide'),
      reply: 'Checked.',
      hold: true,
    })
    onTestFinished(() => held.release())
    await titan.owner({
      args: [
        'task',
        'send',
        task.id,
        '--text',
        'Check the synthetic guide',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the task to have a recorded running turn',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'working',
    })
    clock.set({ at: '2030-12-27T22:03:00.000Z' })
    held.release()
    await until({
      what: 'the held turn to finish',
      check: () => worker.answered >= 2,
    })
    await titan.owner({
      args: [
        'outcome',
        task.id,
        'done',
      ],
    })
    clock.set({ at: '2030-12-27T22:04:00.000Z' })
    const running = await titan.startTask({ key: 'night-still-working' })
    const runningTask = await titan.task({ key: 'night-still-working' })
    const ongoing = app.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Continue the synthetic guide'),
      reply: 'Checked later.',
      hold: true,
    })
    onTestFinished(() => ongoing.release())
    await titan.owner({
      args: [
        'task',
        'send',
        runningTask.id,
        '--text',
        'Continue the synthetic guide',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the second worker to stay running',
      check: () => loadTitan({ titanId: titan.id }).state.cards[runningTask.id]?.sessionActivity === 'working',
    })
    await titan.startTask({ key: 'night-owner-choice' })
    const askedTask = await titan.task({ key: 'night-owner-choice' })
    await workerLine({
      titan,
      key: 'night-owner-choice',
      line: 'waiting: owner: Choose a synthetic cover.',
    })
    await other.startTask({ key: 'night-outside-work' })
    const unrelatedTask = await other.task({ key: 'night-outside-work' })
    clock.set({ at: '2030-12-27T22:06:00.000Z' })
    const ordinary = await titan.owner({
      args: [
        'task',
        'times',
        '--from',
        NOW,
        '--to',
        '2030-12-27T22:06:00.000Z',
      ],
    })
    expect(ordinary.tasks.some((item: { task: string }) => item.task === task.id)).toBe(true)
    await hypnos({
      titan,
      args: ['--end'],
    })
    await titan.owner({
      args: [
        'task',
        'move',
        task.id,
        '--to-titan',
        other.id,
      ],
    })
    const caught = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    const withoutReports = caught.withoutWrapUp as {
      taskId: string
      titanId: string
      summary: null
      link: string
    }[]
    const unreported = withoutReports.find(item => item.taskId === task.id)
    expect(unreported).toMatchObject({
      taskId: task.id,
      titanId: titan.id,
      summary: null,
    })
    expect(unreported?.link).toContain(task.id)
    expect(caught.done.some((item: { taskId: string }) => item.taskId === task.id)).toBe(true)
    const activeTasks = caught.stillRunning.map((item: { taskId: string }) => item.taskId)
    expect(activeTasks).toContain(runningTask.id)
    const ownerTasks = caught.needsYou.map((item: { taskId: string }) => item.taskId)
    expect(ownerTasks).toContain(askedTask.id)
    expect(withoutReports.map(item => item.taskId)).not.toContain(unrelatedTask.id)
    const listed = [
      ...caught.done,
      ...caught.open,
      ...caught.decisions,
      ...caught.needsYou,
      ...caught.stillRunning,
      ...caught.withoutWrapUp,
    ].map((item: { taskId: string }) => item.taskId)

    for (const item of caught.tasks) {
      expect(listed).toContain(item.taskId)
    }

    expect(caught.range).toEqual({
      from: NOW,
      to: '2030-12-27T22:06:00.000Z',
    })
    ongoing.release()
    await until({
      what: 'the ongoing worker to finish after catch-up',
      check: () => running.worker.answered >= 2,
    })
  },
)

test(
  'damaged and torn report lines stay intact while later reports and readable retries remain usable',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    const started = await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan: titan,
        args: ['--end'],
      })
    })
    const empty = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(empty.recordState).toBe('readable')
    expect(empty.decisions).toEqual([])
    const firstArgs = [
      '--night',
      started.night.id,
      '--decision',
      'Keep the draft',
      '--why',
      'Needs review',
      '--effect',
      'No merge yet',
      '--event-id',
      'before-corrupt-history',
    ]
    const saved = await hypnos({
      titan,
      args: firstArgs,
    })
    const path = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'records.log',
    )
    const original = readFileSync(
      path,
      'utf8',
    )
    const broken = `${original}{unreadable report}\n`
    onTestFinished(() => writeFileSync(
      path,
      original,
    ))
    writeFileSync(
      path,
      broken,
    )
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    const partial = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(partial.recordState).toBe('unreadable')
    expect(partial.decisions.map((record: { id: string }) => record.id)).toContain(saved.record.id)
    expect(partial.warnings.length).toBeGreaterThan(0)
    const next = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--decision',
        'A second draft',
        '--why',
        'Still needs review',
        '--effect',
        'No merge',
        '--event-id',
        'after-corrupt-history',
      ],
    })
    expect(next.saved).toBe(true)
    expect(next.warnings.length).toBeGreaterThan(0)
    const afterDamage = readFileSync(
      path,
      'utf8',
    )
    expect(afterDamage.startsWith(broken)).toBe(true)
    expect(JSON.parse(afterDamage.trim().split('\n')
      .at(-1)!)).toMatchObject({
      id: 'after-corrupt-history',
      kind: 'decision',
    })
    const torn = `${afterDamage}{"v":1,"id":`
    writeFileSync(
      path,
      torn,
    )
    const result = await hypnos({
      titan,
      args: [
        '--night',
        started.night.id,
        '--result',
        'Waiting for review',
        '--state',
        'open',
        '--proof',
        'Synthetic draft',
        '--event-id',
        'after-torn-history',
      ],
    })
    expect(result.saved).toBe(true)
    expect(result.warnings.length).toBeGreaterThan(0)
    const appended = readFileSync(
      path,
      'utf8',
    )
    expect(appended.startsWith(`${torn}\n`)).toBe(true)
    expect(JSON.parse(appended.trim().split('\n')
      .at(-1)!)).toMatchObject({
      id: 'after-torn-history',
      kind: 'result',
    })
    const duplicate = await hypnos({
      titan,
      args: firstArgs,
    })
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.record).toEqual(saved.record)
    expect(duplicate.warnings.length).toBeGreaterThan(0)
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(appended)
    await titan.ownerRefused({
      args: [
        'hypnos',
        ...firstArgs.map(value => value === 'No merge yet' ? 'Changed effect' : value),
      ],
    })
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(appended)
    await app.restart({ restored: titan })
    const recovered = await hypnos({
      titan,
      args: [
        '--catch-up',
        '--night',
        started.night.id,
      ],
    })
    expect(recovered.recordState).toBe('unreadable')
    expect(recovered.warnings.length).toBeGreaterThan(0)
    const decisionIds = recovered.decisions.map((record: { id: string }) => record.id)
    expect(decisionIds).toEqual(expect.arrayContaining([
      saved.record.id,
      next.record.id,
    ]))
    const openResultIds = recovered.open.map((item: { result?: { id: string } }) => item.result?.id)
    expect(openResultIds).toContain(result.record.id)
    const backup = `${path}.saved`
    renameSync(
      path,
      backup,
    )
    mkdirSync(path)

    try {
      const refused = await titan.ownerRefused({
        args: [
          'hypnos',
          '--night',
          started.night.id,
          '--decision',
          'Cannot read this file',
          '--event-id',
          'unreadable-file',
        ],
      })
      expect(refused.code).toBe('VALIDATION_ERROR')
    } finally {
      rmSync(
        path,
        {
          recursive: true,
          force: true,
        },
      )
      renameSync(
        backup,
        path,
      )
    }

    expect(readFileSync(
      path,
      'utf8',
    )).toBe(appended)
    writeFileSync(
      path,
      original,
    )
    await hypnos({
      titan,
      args: ['--end'],
    })
  },
)

test(
  'default reports refuse an uncertain current night while explicit readable history remains available',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    const broken = await unreadableNight({ titan })
    await app.restart({ restored: titan })
    const records = join(
      othrysHome(),
      'hypnos',
      broken.seed.night.folder,
      'records.log',
    )
    const refused = await titan.ownerRefused({
      args: [
        'hypnos',
        '--decision',
        'A default report',
        '--event-id',
        'uncertain-default',
      ],
    })
    expect(refused.code).toBe('VALIDATION_ERROR')
    expect(existsSync(records)).toBe(false)
    await titan.ownerRefused({
      args: [
        'hypnos',
        '--catch-up',
      ],
    })
    const historical = await hypnos({
      titan,
      args: [
        '--night',
        broken.seed.night.id,
        '--decision',
        'An explicitly historical report',
        '--event-id',
        'historical-report',
      ],
    })
    expect(historical.night).toBe(broken.seed.night.id)
    expect(readFileSync(
      broken.path,
      'utf8',
    )).toBe(broken.text)
  },
)

test(
  'after restart, plain reads stay quiet while actions, an overdue wake and a rules file edit update the page once',
  async () => {
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await app.titan()
    await hypnos({
      titan,
      args: [
        '--rules',
        RULES,
      ],
    })
    await hypnos({
      titan,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    onTestFinished(async () => {
      await hypnos({
        titan,
        args: ['--end'],
      })
    })
    await app.restart({ restored: titan })
    const first = await hypnos({ titan })
    clock.set({ at: '2030-12-27T22:10:00.000Z' })
    const second = await hypnos({ titan })
    expect(second.night.id).toBe(first.night.id)
    expect(second.revision).toBe(first.revision)
    const noted = await hypnos({
      titan,
      args: [
        '--note',
        'Quiet reads change nothing.',
      ],
    })
    expect(noted.revision).toBeGreaterThan(second.revision)
    expect((await hypnos({ titan })).revision).toBe(noted.revision)
    clock.set({ at: '2030-12-28T08:00:00.000Z' })
    const woke = await hypnos({ titan })
    expect(woke.night).toBeNull()
    expect(woke.lastNight.endedAt).toBeTruthy()
    expect(woke.revision).toBeGreaterThan(noted.revision)
    expect((await hypnos({ titan })).revision).toBe(woke.revision)
    const page = () => nightService().page({ titanId: titan.id })
    const beforeFile = page()
    writeFileSync(
      memoryPath({ file: nightRulesFile({ titanId: titan.id }) }),
      'Keep the current night concise.',
    )
    const afterFile = page()
    expect(afterFile.rules).toBe('Keep the current night concise.')
    expect(afterFile.revision).toBeGreaterThan(beforeFile.revision)
    expect(page().revision).toBe(afterFile.revision)
  },
)
