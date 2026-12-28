// Runs for: apps/server/hypnos, apps/server/memory, apps/server/poleis, apps/server/workers, apps/server/titan, apps/server/app, apps/server/cli
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { memoryFiles } from '#memory/files.ts'
import { othrysHome } from '#store/paths.ts'
import { runBaselineServer } from '../setup/baseline-server.ts'
import { useFakeClock } from '../setup/clock.ts'
import { startOthrys, type Othrys, type Titan } from '../setup/othrys.ts'

const NOW = '2030-12-27T22:00:00.000Z'
const WAKE = '2030-12-28T07:30:00.000Z'
const RULES = 'Continue approved work. Leave archive decisions for morning.'
let app: Othrys

beforeAll(async () => {
  app = await startOthrys()
})

async function workspace({ name }: { name: string }) {
  const titan = await app.titan()
  await titan.owner({
    args: [
      'polis',
      '--new',
      '--name',
      name,
      '--accounts',
      'claude:test,codex:test',
    ],
  })
  await titan.owner({
    args: [
      'titan',
      'set',
      '--polis',
      name,
    ],
  })

  return titan
}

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
  })).output

const nightFolders = () => readdirSync(
  join(
    othrysHome(),
    'hypnos',
  ),
  { withFileTypes: true },
)
  .filter(entry => entry.isDirectory())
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
    const titan = await workspace({ name: 'night-rules' })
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
    expect(memoryFiles().map(file => file.file)).not.toContain('poleis/night-rules.hypnos.md')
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
  'starts and ends race once per workspace and do not affect another workspace',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const first = await workspace({ name: 'night-race' })
    const second = await app.titan()
    await second.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'night-race',
      ],
    })
    const other = await workspace({ name: 'night-other' })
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
    const separate = await hypnos({
      titan: other,
      args: [
        '--start',
        '--wake-at',
        WAKE,
      ],
    })
    expect(separate.night.workspaceId).not.toBe(a.night.workspaceId)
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
  'renaming a workspace moves its rules, keeps its identity and never moves night folders',
  async () => {
    useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await workspace({ name: 'before-night-rename' })
    const saved = await hypnos({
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
    const folders = nightFolders()
    expect(started.night.folder).toMatch(/^2030-12-27-2200--[0-9a-f-]+$/)
    await titan.owner({
      args: [
        'polis',
        '--name',
        'before-night-rename',
        '--rename',
        'after-night-rename',
      ],
    })
    const renamed = await hypnos({ titan })
    expect(renamed.polis).toBe('after-night-rename')
    expect(renamed.night.id).toBe(started.night.id)
    expect(renamed.night.workspaceId).toBe(started.night.workspaceId)
    expect(readFileSync(
      renamed.rulesFile,
      'utf8',
    )).toBe(RULES)
    expect(renamed.rulesFile).not.toBe(saved.rulesFile)
    expect(nightFolders()).toEqual(folders)
    await app.restart({ restored: titan })
    expect((await hypnos({ titan })).night.id).toBe(started.night.id)
    await hypnos({
      titan,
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
    const titan = await workspace({ name: 'night-recovery' })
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
    const clock = useFakeClock({
      now: NOW,
      dateOnly: true,
    })
    const titan = await workspace({ name: 'night-backwards' })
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
    const log = join(
      othrysHome(),
      'hypnos',
      started.night.folder,
      'night.log',
    )
    const before = readFileSync(
      log,
      'utf8',
    )
    await app.restart({
      restored: titan,
      whileStopped: async () => {
        await runBaselineServer({ titanId: titan.id })
        expect(readFileSync(
          log,
          'utf8',
        )).toBe(before)
        clock.set({ at: '2030-12-28T08:00:00.000Z' })
      },
    })
    const recovered = await hypnos({ titan })
    expect(recovered.night).toBeNull()
    expect(recovered.lastNight.id).toBe(started.night.id)
    expect((await titan.task({ key: 'baseline-night' })).title).toBe('Created by the baseline server')
  },
  600_000,
)
