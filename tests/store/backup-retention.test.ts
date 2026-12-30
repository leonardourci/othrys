// Runs for: apps/server/store, apps/server/app, apps/server/memory/archive.ts, apps/server/settings/poleis-move.ts, scripts/migrations
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { beginBackupRetention } from '#store/backup-retention.ts'
import { backupIdentity, listBackups, recordBackup } from '#store/backups.ts'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until } from '../setup/othrys.ts'

const removal = vi.hoisted(() => ({
  hold: undefined as {
    entered: boolean
    wait: Promise<void>
  } | undefined,
}))

vi.mock(
  'node:fs/promises',
  async () => {
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

    return {
      ...real,
      // eslint-disable-next-line othrys/object-params -- Node owns the argument signature.
      rm: async (...args: Parameters<typeof real.rm>) => {
        const held = removal.hold

        if (held && String(args[0]).includes('.othrys-removing-')) {
          removal.hold = undefined
          held.entered = true
          await held.wait
        }

        return real.rm(...args)
      },
    }
  },
)

const diagnosticLines = () => logFiles().flatMap(file => readFileSync(
  file.path,
  'utf8',
)
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line) as {
    operation: string
    status?: string
    name?: string
  }))

const DAY = 24 * 60 * 60_000
const MEMORY_COPY = 'memory-files-2026-12-02T06-04-21.646Z'
const SESSION_COPY = 'save-session-turns-2026-11-28T02-34-18.173Z'

function migrationCopy({
  home,
  name,
}: {
  home: string
  name: string
}): string {
  const path = join(
    home,
    'backups',
    name,
  )
  mkdirSync(
    join(
      path,
      'titans',
      'default',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      path,
      'titans',
      'default',
      'titan.log',
    ),
    '{"v":1,"n":1,"t":"state"}\n',
  )

  return path
}

const ledger = ({ home }: { home: string }) => JSON.parse(readFileSync(
  join(
    home,
    'runtime',
    'backup-retention.json',
  ),
  'utf8',
)) as {
  starting: boolean
  backups: Record<string, {
    identity: string
    healthyMs: number
    removing?: string
  }>
}

test(
  'the daemon removes its migration copies after a healthy week across restarts, excluding downtime, and reports everything else',
  async () => {
    const home = othrysHome()
    const memory = migrationCopy({
      home,
      name: MEMORY_COPY,
    })
    const sessions = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    const personal = join(
      home,
      'backups',
      'personal-copy',
    )
    writeFileSync(
      personal,
      'keep me',
    )
    const misleading = join(
      home,
      'backups',
      'memory-files-2026-12-03T01-00-00.000Z',
    )
    mkdirSync(misleading)
    writeFileSync(
      join(
        misleading,
        'notes.txt',
      ),
      'not a migration backup',
    )
    const link = join(
      home,
      'backups',
      'save-session-turns-2026-12-03T01-00-00.000Z',
    )
    symlinkSync(
      sessions,
      link,
      'dir',
    )
    let clock = 0
    const othrys = await startOthrys({
      diskCleanupMs: 50,
      backupRetentionNow: () => clock,
    })
    await until({
      what: 'backup health to start after the daemon is ready',
      check: () => ledger({ home }).backups[MEMORY_COPY] !== undefined,
    })
    clock += 3 * DAY
    await until({
      what: 'three healthy days to be saved',
      check: () => ledger({ home }).backups[MEMORY_COPY]?.healthyMs === 3 * DAY,
    })
    await othrys.restart({
      whileStopped: () => {
        clock += 30 * DAY
      },
    })
    await until({
      what: 'the restarted daemon to become healthy',
      check: () => !ledger({ home }).starting,
    })
    expect(existsSync(memory)).toBe(true)
    expect(ledger({ home }).backups[MEMORY_COPY]?.healthyMs).toBe(3 * DAY)
    clock += 4 * DAY - 1
    await until({
      what: 'the last millisecond before expiry',
      check: () => ledger({ home }).backups[MEMORY_COPY]?.healthyMs === 7 * DAY - 1,
    })
    expect(existsSync(memory)).toBe(true)
    clock += 1
    await until({
      what: 'both Othrys migration backups to expire',
      check: () => !existsSync(memory) && !existsSync(sessions)
        && ledger({ home }).backups[MEMORY_COPY] === undefined
        && ledger({ home }).backups[SESSION_COPY] === undefined,
    })
    expect(readFileSync(
      personal,
      'utf8',
    )).toBe('keep me')
    expect(existsSync(misleading)).toBe(true)
    expect(listBackups({ home }).map(entry => [
      entry.name,
      entry.kind,
    ])).toEqual([
      [
        'memory-files-2026-12-03T01-00-00.000Z',
        undefined,
      ],
      [
        'personal-copy',
        undefined,
      ],
      [
        'save-session-turns-2026-12-03T01-00-00.000Z',
        undefined,
      ],
    ])
    await flushLogs()
    expect(diagnosticLines().some(line => line.operation === 'home.backup.unmanaged'
      && line.status?.includes('personal-copy'))).toBe(true)
    expect(diagnosticLines().some(line => line.operation === 'home.backup.reclaim'
      && line.name === SESSION_COPY)).toBe(true)

    const after = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    recordBackup({
      home,
      path: after,
      kind: 'session-turns',
    })
    await until({
      what: 'the new backup to start its own clock',
      check: () => ledger({ home }).backups[SESSION_COPY]?.healthyMs === 0,
    })
    clock += 6 * DAY
    await until({
      what: 'six healthy days for the new backup',
      check: () => ledger({ home }).backups[SESSION_COPY]?.healthyMs === 6 * DAY,
    })
    const format = join(
      home,
      'home-format.json',
    )
    const supported = readFileSync(
      format,
      'utf8',
    )
    await expect(othrys.restart({
      whileStopped: () => writeFileSync(
        format,
        '{broken',
      ),
    })).rejects.toThrow()
    writeFileSync(
      format,
      supported,
    )
    await othrys.restart()
    await until({
      what: 'a successful retry to reset backup health after a failed preflight',
      check: () => !ledger({ home }).starting,
    })
    expect(ledger({ home }).backups[SESSION_COPY]?.healthyMs).toBe(0)

    const released = Promise.withResolvers<void>()
    const held = {
      entered: false,
      wait: released.promise,
    }
    removal.hold = held
    onTestFinished(() => released.resolve())
    clock += 7 * DAY
    await until({
      what: 'recursive removal to start',
      check: () => held.entered,
    })
    await othrys.stop()
    const afterStop = readFileSync(
      join(
        home,
        'runtime',
        'backup-retention.json',
      ),
      'utf8',
    )
    released.resolve()
    await until({
      what: 'the already-running removal to end after shutdown',
      check: () => !existsSync(join(
        home,
        'backups',
        ledger({ home }).backups[SESSION_COPY]!.removing!,
      )),
    })
    expect(readFileSync(
      join(
        home,
        'runtime',
        'backup-retention.json',
      ),
      'utf8',
    )).toBe(afterStop)
    const recovered = beginBackupRetention({
      home,
      now: () => clock,
    })
    recovered.ready()
    await recovered.check()
    expect(ledger({ home }).backups[SESSION_COPY]).toBeUndefined()
    recovered.stop()
  },
)

test(
  'a failed start resets accumulated health, and an incomplete start is detected after a crash',
  async () => {
    const home = join(
      process.env.TMPDIR!,
      'failed-backup-start',
    )
    const path = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    let clock = 0
    const first = beginBackupRetention({
      home,
      now: () => clock,
    })
    first.ready()
    clock += 4 * DAY
    first.stop()
    const failed = beginBackupRetention({
      home,
      now: () => clock,
    })
    failed.failed()
    clock += 100 * DAY
    const retry = beginBackupRetention({
      home,
      now: () => clock,
    })
    retry.ready()
    clock += 4 * DAY
    await retry.check()
    expect(existsSync(path)).toBe(true)
    retry.stop()
    beginBackupRetention({
      home,
      now: () => clock,
    })
    const afterCrash = beginBackupRetention({
      home,
      now: () => clock,
    })
    afterCrash.ready()
    clock += 6 * DAY
    await afterCrash.check()
    expect(existsSync(path)).toBe(true)
    clock += DAY
    await afterCrash.check()
    expect(existsSync(path)).toBe(false)
    await afterCrash.check()
    afterCrash.stop()
  },
)

test(
  'recorded backups expire, replacements and linked backup roots stay untouched, and a damaged health record cannot authorize deletion',
  async () => {
    const home = join(
      process.env.TMPDIR!,
      'replaced-backup',
    )
    const path = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    const archive = join(
      home,
      'backups',
      'archive.md',
    )
    writeFileSync(
      archive,
      '# Archive\n',
    )
    recordBackup({
      home,
      path: archive,
      kind: 'memory-archive',
    })
    recordBackup({
      home,
      path,
      kind: 'session-turns',
    })
    let clock = 0
    const running = beginBackupRetention({
      home,
      now: () => clock,
    })
    running.ready()
    renameSync(
      path,
      join(
        home,
        'saved-outside-backups',
      ),
    )
    const replacement = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    clock += 7 * DAY
    await running.check()
    expect(existsSync(replacement)).toBe(true)
    expect(existsSync(archive)).toBe(false)
    expect(existsSync(join(
      home,
      'saved-outside-backups',
    ))).toBe(true)
    renameSync(
      join(
        home,
        'backups',
      ),
      join(
        home,
        'backups-moved',
      ),
    )
    symlinkSync(
      join(
        home,
        'backups-moved',
      ),
      join(
        home,
        'backups',
      ),
      'dir',
    )
    clock += 7 * DAY
    await running.check()
    expect(existsSync(replacement)).toBe(true)
    running.stop()
    writeFileSync(
      join(
        home,
        'runtime',
        'backup-retention.json',
      ),
      '{"v":1,',
    )
    expect(() => beginBackupRetention({ home })).toThrow()
    expect(existsSync(replacement)).toBe(true)
  },
)

test.each([
  { removed: false },
  { removed: true },
])(
  'a stopped cleanup finishes from its durable record (removal completed: $removed)',
  async ({ removed }) => {
    const home = join(
      process.env.TMPDIR!,
      `interrupted-backup-removal-${removed}`,
    )
    const path = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    const running = beginBackupRetention({
      home,
      now: () => 0,
    })
    running.ready()
    running.stop()
    const saved = ledger({ home })
    const identity = backupIdentity({ path })!
    const removing = '.othrys-removing-00000000-0000-4000-8000-000000000001'
    saved.backups[SESSION_COPY] = {
      identity,
      healthyMs: 7 * DAY,
      removing,
    }
    writeFileSync(
      join(
        home,
        'runtime',
        'backup-retention.json',
      ),
      JSON.stringify(saved),
    )
    const staged = join(
      home,
      'backups',
      removing,
    )
    renameSync(
      path,
      staged,
    )
    rmSync(
      join(
        staged,
        'titans',
      ),
      { recursive: true },
    )

    if (removed) {
      rmSync(
        staged,
        { recursive: true },
      )
    }

    const next = beginBackupRetention({
      home,
      now: () => 0,
    })
    next.ready()
    await next.check()
    expect(existsSync(path)).toBe(false)
    expect(existsSync(staged)).toBe(false)
    expect(ledger({ home }).backups).toEqual({})
    await next.check()
    next.stop()
  },
)

test(
  'a changed staged backup with an occupied original name stays unmanaged without repeated recovery warnings',
  async () => {
    const home = join(
      process.env.TMPDIR!,
      'changed-staged-backup',
    )
    const original = migrationCopy({
      home,
      name: SESSION_COPY,
    })
    const running = beginBackupRetention({
      home,
      now: () => 0,
    })
    running.ready()
    running.stop()
    const saved = ledger({ home })
    const removing = '.othrys-removing-00000000-0000-4000-8000-000000000002'
    saved.backups[SESSION_COPY]!.removing = removing
    saved.backups[SESSION_COPY]!.healthyMs = 7 * DAY
    writeFileSync(
      join(
        home,
        'runtime',
        'backup-retention.json',
      ),
      JSON.stringify(saved),
    )
    renameSync(
      original,
      join(
        home,
        'original-saved-outside-backups',
      ),
    )
    migrationCopy({
      home,
      name: SESSION_COPY,
    })
    const staged = join(
      home,
      'backups',
      removing,
    )
    mkdirSync(staged)
    writeFileSync(
      join(
        staged,
        'notes.txt',
      ),
      'keep the changed backup',
    )
    const recovered = beginBackupRetention({
      home,
      now: () => 0,
    })
    recovered.ready()
    await recovered.check()
    expect(ledger({ home }).backups[SESSION_COPY]?.removing).toBeUndefined()
    expect(readFileSync(
      join(
        staged,
        'notes.txt',
      ),
      'utf8',
    )).toBe('keep the changed backup')
    expect(existsSync(original)).toBe(true)
    await flushLogs()
    const warnings = diagnosticLines().filter(line => line.operation === 'home.backup.reclaim'
    && line.status === 'Backup changed; left untouched').length
    await recovered.check()
    await flushLogs()
    expect(diagnosticLines().filter(line => line.operation === 'home.backup.reclaim'
    && line.status === 'Backup changed; left untouched')).toHaveLength(warnings)
    expect(listBackups({ home }).find(entry => entry.name === removing)?.kind).toBeUndefined()
    recovered.stop()
  },
)
