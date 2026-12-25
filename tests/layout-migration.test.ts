import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, onTestFinished, test } from 'vitest'
import { copyIntoNewLayout, hasOldTaskFolders, migrateOldLayout, readManifest, removeOldLayout, switchHomeFormat, verifyNewLayout } from '#store/layout-migration.ts'
import { createTitanFiles, readHomeFiles } from '#store/file-home.ts'
import { closeNativeHomes } from '#core/native-home.ts'
import { startOthrys } from './setup/othrys.ts'
import { taskFolder } from './setup/task-folder.ts'
import { writeSnapshot } from '#store/snapshot.ts'

const AT = '2026-11-21T03:00:00.000Z'
const line = ({
  n,
  id,
  event,
}: {
  n: number
  id: string
  event: unknown
}) => `${JSON.stringify({
  n,
  at: AT,
  by: 'owner',
  t: n === 1 ? 'created' : 'say',
  id,
  event,
})}\n`

function oldTask({
  home,
  titan,
  task,
  project,
  later,
}: {
  home: string
  titan: string
  task: string
  project?: string
  later?: string | null
}) {
  const dir = join(
    home,
    'titans',
    titan,
    'tasks',
    task,
  )
  mkdirSync(
    dir,
    { recursive: true },
  )
  writeFileSync(
    join(
      dir,
      'task.log',
    ),
    line({
      n: 1,
      id: `${task}-created`,
      event: {
        titanId: titan,
        type: 'task.created',
        data: { project },
      },
    }) + (later === undefined ? '' : line({
      n: 2,
      id: `${task}-project`,
      event: {
        type: 'task.project',
        data: { after: later },
      },
    })),
  )
  writeFileSync(
    join(
      dir,
      'worker.log',
    ),
    'note: hi\n',
  )
}

function oldHome() {
  const home = mkdtempSync(join(
    tmpdir(),
    'othrys-layout-',
  ))

  for (const titan of [
    'a',
    'b',
  ]) {
    createTitanFiles({
      home,
      titan,
      entries: [
        {
          at: AT,
          by: 'owner',
          t: 'config',
          id: 'titan-config',
          name: titan,
        },
      ],
    })
  }

  oldTask({
    home,
    titan: 'a',
    task: 'in-project',
    project: 'Off Finance',
  })
  oldTask({
    home,
    titan: 'a',
    task: 'changed-project',
    project: 'othrys',
    later: 'Off Finance',
  })
  oldTask({
    home,
    titan: 'b',
    task: 'cleared-project',
    project: 'othrys',
    later: null,
  })
  oldTask({
    home,
    titan: 'b',
    task: 'an-idea',
  })
  mkdirSync(
    join(
      home,
      'memory',
      'projects',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      home,
      'memory',
      'projects',
      'off-finance.md',
    ),
    'finance notes\n',
  )
  mkdirSync(
    join(
      home,
      'memory',
      'titans',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      home,
      'memory',
      'titans',
      'a.md',
    ),
    'a notes\n',
  )

  return home
}

test(
  'the migration copies every task to its final project or ideas folder, verifies them, switches the format, and keeps the originals until cleanup',
  () => {
    const home = oldHome()
    expect(hasOldTaskFolders({ home })).toBe(true)
    copyIntoNewLayout({ home })

    expect(verifyNewLayout({ home })).toEqual([])
    expect(() => removeOldLayout({ home })).toThrow(/format 2/)
    const where = ({ path }: { path: string[] }) => existsSync(join(
      home,
      ...path,
      'task.log',
    ))
    expect(where({
      path: [
        'projects',
        'off-finance',
        'tasks',
        'in-project',
      ],
    })).toBe(true)
    expect(where({
      path: [
        'projects',
        'off-finance',
        'tasks',
        'changed-project',
      ],
    })).toBe(true)
    expect(where({
      path: [
        'titans',
        'b',
        'ideas',
        'cleared-project',
      ],
    })).toBe(true)
    expect(where({
      path: [
        'titans',
        'b',
        'ideas',
        'an-idea',
      ],
    })).toBe(true)
    expect(readFileSync(
      join(
        home,
        'projects',
        'off-finance',
        'memory.md',
      ),
      'utf8',
    )).toBe('finance notes\n')
    expect(readFileSync(
      join(
        home,
        'titans',
        'a',
        'memory.md',
      ),
      'utf8',
    )).toBe('a notes\n')
    switchHomeFormat({ home })
    expect(JSON.parse(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    ))).toEqual({ version: 2 })
    expect(existsSync(join(
      home,
      'titans',
      'a',
      'tasks',
      'in-project',
    ))).toBe(true)
    expect(removeOldLayout({ home })).toBe(4)
    expect(removeOldLayout({ home })).toBe(0)
    expect(hasOldTaskFolders({ home })).toBe(false)
    expect(verifyNewLayout({ home })).toEqual([])
  },
)

test(
  'a migration cut short resumes: a half-copied task is copied again and finished ones are kept',
  () => {
    const home = oldHome()
    const manifest = copyIntoNewLayout({ home })
    const cut = manifest.items.find(item => item.task === 'in-project')
    const partial = manifest.items.find(item => item.task === 'changed-project')

    if (!cut || !partial) {
      throw new Error('Expected both project tasks in the migration plan')
    }

    cut.copied = false
    writeFileSync(
      join(
        home,
        'migrations',
        'projects-as-folders',
        'manifest.json',
      ),
      JSON.stringify(manifest),
    )
    writeFileSync(
      join(
        cut.to,
        'task.log',
      ),
      'half\n',
    )
    expect(verifyNewLayout({ home })[0]).toContain('not an exact copy')
    mkdirSync(`${partial.to}.migrating`)
    writeFileSync(
      join(
        `${partial.to}.migrating`,
        'partial',
      ),
      'x',
    )
    partial.copied = false
    writeFileSync(
      join(
        home,
        'migrations',
        'projects-as-folders',
        'manifest.json',
      ),
      JSON.stringify(manifest),
    )
    rmSyncFolder({ path: partial.to })

    expect(() => copyIntoNewLayout({ home })).toThrow(/differs/)
    rmSyncFolder({ path: cut.to })
    copyIntoNewLayout({ home })

    expect(verifyNewLayout({ home })).toEqual([])
    expect(readManifest({ home })?.items.every(item => item.copied)).toBe(true)
    expect(readdirSync(join(
      home,
      'projects',
      'off-finance',
      'tasks',
    )).some(name => name.endsWith('.migrating'))).toBe(false)
  },
)

test(
  'a copied task needs the same log as its original and its owner file, even when the created event names the same Titan',
  () => {
    const home = oldHome()
    copyIntoNewLayout({ home })
    const log = join(
      home,
      'projects/off-finance/tasks/in-project/task.log',
    )
    const copied = readFileSync(log)
    writeFileSync(
      log,
      'changed\n',
    )
    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
    writeFileSync(
      log,
      copied,
    )
    rmSync(join(
      home,
      'projects/off-finance/tasks/in-project/owner',
    ))
    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
  },
)

function rmSyncFolder({ path }: { path: string }) {
  rmSync(
    path,
    {
      recursive: true,
      force: true,
    },
  )
}

test(
  'starting on a home with old task folders migrates it once and leaves the originals',
  () => {
    const home = oldHome()

    expect(migrateOldLayout({ home })).toBe(true)
    expect(verifyNewLayout({ home })).toEqual([])
    const memory = join(
      home,
      'projects/off-finance/memory.md',
    )
    writeFileSync(
      memory,
      'edited after upgrade\n',
    )
    expect(migrateOldLayout({ home })).toBe(false)
    expect(readFileSync(
      memory,
      'utf8',
    )).toBe('edited after upgrade\n')
    expect(JSON.parse(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    ))).toEqual({ version: 2 })
    expect(existsSync(join(
      home,
      'titans',
      'a',
      'tasks',
      'in-project',
    ))).toBe(true)
  },
)

test(
  'an upgrade moves memory even when there are no old tasks',
  () => {
    const home = oldHome()

    for (const titan of [
      'a',
      'b',
    ]) {
      rmSyncFolder({
        path: join(
          home,
          'titans',
          titan,
          'tasks',
        ),
      })
    }

    expect(migrateOldLayout({ home })).toBe(true)
    expect(readFileSync(
      join(
        home,
        'titans/a/memory.md',
      ),
      'utf8',
    )).toBe('a notes\n')
  },
)

test(
  'retained originals cannot trigger a downgrade of a newer home',
  () => {
    const home = oldHome()
    const marker = join(
      home,
      'home-format.json',
    )
    writeFileSync(
      marker,
      '{"version":3}',
    )
    expect(migrateOldLayout({ home })).toBe(false)
    expect(readFileSync(
      marker,
      'utf8',
    )).toBe('{"version":3}')
    expect(readManifest({ home })).toBeUndefined()
  },
)

test(
  'a corrupt or missing Titan log blocks the switch even when its task logs load',
  () => {
    const home = oldHome()
    const log = join(
      home,
      'titans/a/titan.log',
    )
    writeFileSync(
      log,
      `broken\n${readFileSync(
        log,
        'utf8',
      )}`,
    )

    expect(() => migrateOldLayout({ home })).toThrow(/not verified/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)

    const without = oldHome()
    rmSync(join(
      without,
      'titans/a/titan.log',
    ))
    expect(() => migrateOldLayout({ home: without })).toThrow(/not verified/)
    expect(existsSync(join(
      without,
      'home-format.json',
    ))).toBe(false)
  },
)

test(
  'starts that fail again on the same damaged Titan log keep one copy of the tasks',
  () => {
    const home = oldHome()
    const log = join(
      home,
      'titans/a/titan.log',
    )
    writeFileSync(
      log,
      `broken\n${readFileSync(
        log,
        'utf8',
      )}`,
    )

    for (const start of [
      'first',
      'second',
      'third',
    ]) {
      expect(
        () => migrateOldLayout({ home }),
        start,
      ).toThrow(/not verified/)
    }

    expect(readdirSync(join(
      home,
      'migrations/projects-as-folders',
    ))).toEqual(['manifest.json'])
  },
)

test(
  'an edited original blocks a switch based on a stale manifest',
  () => {
    const home = oldHome()
    copyIntoNewLayout({ home })
    oldTask({
      home,
      titan: 'a',
      task: 'in-project',
      project: 'changed',
    })
    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
  },
)

test.each([
  { withSnapshot: false },
  { withSnapshot: true },
])(
  'a task whose log is damaged moves as it is, marked, beside the healthy ones, and its original stays (snapshot present: $withSnapshot)',
  ({ withSnapshot }) => {
    const home = oldHome()
    const log = join(
      home,
      'titans/a/tasks/in-project/task.log',
    )
    const first = readFileSync(
      log,
      'utf8',
    )
    writeFileSync(
      log,
      first + 'broken\n' + line({
        n: 3,
        id: 'later',
        event: {},
      }),
    )

    if (withSnapshot) {
      const dir = join(
        home,
        'titans/a',
      )
      writeSnapshot({
        dir,
        snapshot: {
          v: 1,
          at: AT,
          titan: {
            n: 1,
            bytes: readFileSync(join(
              dir,
              'titan.log',
            )).length,
          },
          tasks: {
            'in-project': {
              task: {
                n: 3,
                bytes: readFileSync(log).length,
              },
              worker: 0,
            },
          },
          state: { tasks: ['in-project'] },
        },
      })
    }

    const damaged = readFileSync(
      log,
      'utf8',
    )

    expect(migrateOldLayout({ home })).toBe(true)
    const { tasks } = readHomeFiles({
      home,
      checkSnapshot: () => false,
    }).get('a')!
    expect(tasks['in-project']?.issue?.code).toBe('LOG_CORRUPT')
    expect(tasks['changed-project']?.issue).toBeUndefined()

    for (const path of [
      log,
      join(
        taskFolder({
          home,
          task: 'in-project',
        }),
        'task.log',
      ),
    ]) {
      expect(readFileSync(
        path,
        'utf8',
      )).toBe(damaged)
    }
  },
)

test(
  'an invalid Titan folder cannot hide a legacy task from the upgrade',
  () => {
    const home = oldHome()
    oldTask({
      home,
      titan: 'invalid owner!',
      task: 'unaccounted',
    })
    expect(() => migrateOldLayout({ home })).toThrow(/Invalid Titan folder/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
  },
)

test(
  'a linked legacy task cannot disappear from the migration inventory',
  () => {
    const home = oldHome()
    const source = join(
      home,
      'titans/a/tasks/in-project',
    )
    const saved = join(
      home,
      'saved-task',
    )
    renameSync(
      source,
      saved,
    )
    symlinkSync(
      saved,
      source,
      'dir',
    )
    expect(() => migrateOldLayout({ home })).toThrow(/not a file-store directory/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
  },
)

test(
  'migration refuses a linked project folder before writing through it',
  () => {
    const home = oldHome()
    const outside = mkdtempSync(join(
      tmpdir(),
      'othrys-unrelated-',
    ))
    mkdirSync(join(
      home,
      'projects',
    ))
    symlinkSync(
      outside,
      join(
        home,
        'projects/off-finance',
      ),
      'dir',
    )
    expect(() => migrateOldLayout({ home })).toThrow(/not a file-store directory/)
    expect(readdirSync(outside)).toEqual([])
  },
)

test(
  'migration refuses a linked memory source instead of importing unrelated text',
  () => {
    const home = oldHome()
    const memory = join(
      home,
      'memory/projects/off-finance.md',
    )
    const unrelated = join(
      home,
      'unrelated.md',
    )
    renameSync(
      memory,
      unrelated,
    )
    symlinkSync(
      unrelated,
      memory,
    )

    expect(() => migrateOldLayout({ home })).toThrow(/regular file/)
    expect(existsSync(join(
      home,
      'projects/off-finance/memory.md',
    ))).toBe(false)
  },
)

test(
  'a conflicting project memory file survives an attempted migration',
  () => {
    const home = oldHome()
    const project = join(
      home,
      'projects/off-finance',
    )
    mkdirSync(
      project,
      { recursive: true },
    )
    const memory = join(
      project,
      'memory.md',
    )
    writeFileSync(
      memory,
      'independent notes\n',
    )
    expect(() => migrateOldLayout({ home })).toThrow(/differs/)
    expect(readFileSync(
      memory,
      'utf8',
    )).toBe('independent notes\n')
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
  },
)

test.each([
  { name: 'worker.log' },
  { name: 'activity.log' },
])(
  'migration and cleanup preserve the original when the copied $name is missing, and an activity log without an original blocks the switch',
  ({ name }) => {
    const home = oldHome()
    const original = join(
      home,
      'titans/a/tasks/in-project',
      name,
    )
    const copy = join(
      home,
      'projects/off-finance/tasks/in-project',
      name,
    )
    writeFileSync(
      original,
      'saved history\n',
    )
    const unrelated = join(
      home,
      'projects/off-finance/tasks/changed-project/activity.log',
    )
    copyIntoNewLayout({ home })
    writeFileSync(
      unrelated,
      'unrelated history\n',
    )
    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
    rmSync(unrelated)
    rmSync(copy)
    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
    writeFileSync(
      copy,
      readFileSync(original),
    )
    switchHomeFormat({ home })
    rmSync(copy)
    expect(() => removeOldLayout({ home })).toThrow(/not verified/)
    expect(readFileSync(
      original,
      'utf8',
    )).toBe('saved history\n')
  },
)

test(
  'cleanup refuses to delete originals through a redirected tasks folder',
  () => {
    const home = oldHome()
    migrateOldLayout({ home })
    const tasks = join(
      home,
      'titans/a/tasks',
    )
    const saved = join(
      home,
      'saved-tasks',
    )
    renameSync(
      tasks,
      saved,
    )
    symlinkSync(
      saved,
      tasks,
      'dir',
    )
    expect(() => removeOldLayout({ home })).toThrow(/not a file-store directory/)
    expect(existsSync(join(
      saved,
      'in-project/task.log',
    ))).toBe(true)
  },
)

test(
  'cleanup keeps the original memory when the destination is a link back to it',
  () => {
    const home = oldHome()
    migrateOldLayout({ home })
    const original = join(
      home,
      'memory/projects/off-finance.md',
    )
    const copy = join(
      home,
      'projects/off-finance/memory.md',
    )
    rmSync(copy)
    symlinkSync(
      original,
      copy,
    )

    expect(() => removeOldLayout({ home })).toThrow(/not verified/)
    expect(readFileSync(
      original,
      'utf8',
    )).toBe('finance notes\n')
  },
)

test(
  'cleanup checks the actual memory destination even if the manifest points back to the original',
  () => {
    const home = oldHome()
    migrateOldLayout({ home })
    const manifest = readManifest({ home })
    const memory = manifest?.memory.find(item => item.from.endsWith('off-finance.md'))

    if (!manifest || !memory) {
      throw new Error('Expected the migrated project memory')
    }

    rmSync(memory.to)
    memory.to = memory.from
    writeFileSync(
      join(
        home,
        'migrations/projects-as-folders/manifest.json',
      ),
      JSON.stringify(manifest),
    )
    expect(() => removeOldLayout({ home })).toThrow(/wrong destination/)
    expect(readFileSync(
      join(
        home,
        'memory/projects/off-finance.md',
      ),
      'utf8',
    )).toBe('finance notes\n')
  },
)

test(
  'cleanup preserves old memory when the original or its copy was edited after the switch',
  () => {
    const home = oldHome()
    migrateOldLayout({ home })
    const original = join(
      home,
      'memory/titans/a.md',
    )
    writeFileSync(
      original,
      'late edit\n',
    )
    expect(() => removeOldLayout({ home })).toThrow(/memory file differs from the original/)
    expect(readFileSync(
      original,
      'utf8',
    )).toBe('late edit\n')

    writeFileSync(
      original,
      'a notes\n',
    )
    writeFileSync(
      join(
        home,
        'projects/off-finance/memory.md',
      ),
      'replacement notes\n',
    )
    expect(() => removeOldLayout({ home })).toThrow(/memory file differs from the original/)
    expect(readFileSync(
      join(
        home,
        'memory/projects/off-finance.md',
      ),
      'utf8',
    )).toBe('finance notes\n')
  },
)

function migrated() {
  const home = oldHome()
  copyIntoNewLayout({ home })
  switchHomeFormat({ home })

  return home
}

const newFolder = ({
  home,
  task,
}: {
  home: string
  task: string
}) => join(
  home,
  'projects',
  task === 'an-idea' || task === 'cleared-project' ? '' : 'off-finance',
  task === 'an-idea' || task === 'cleared-project' ? '' : 'tasks',
  task,
)

test(
  'cleanup accepts a task log that grew, ignores derived files, joins stale runtime links and removes the old folders',
  () => {
    const home = migrated()
    const folder = newFolder({
      home,
      task: 'in-project',
    })
    const old = join(
      home,
      'titans/a/tasks/in-project',
    )
    appendFileSync(
      join(
        folder,
        'task.log',
      ),
      line({
        n: 2,
        id: 'later',
        event: {},
      }),
    )
    writeFileSync(
      join(
        old,
        'state.md',
      ),
      'stale derived state\n',
    )
    writeFileSync(
      join(
        folder,
        'state.md',
      ),
      'newer derived state\n',
    )
    const runtime = join(
      home,
      'runtime/tasks/in-project',
    )
    mkdirSync(
      runtime,
      { recursive: true },
    )
    linkSync(
      join(
        old,
        'worker.log',
      ),
      join(
        runtime,
        'worker.log',
      ),
    )
    linkSync(
      join(
        old,
        'task.log',
      ),
      join(
        runtime,
        'task.log',
      ),
    )
    appendFileSync(
      join(
        runtime,
        'worker.log',
      ),
      'note: written after the move\n',
    )
    const existingFile = join(
      folder,
      'worker.log.relinking',
    )
    writeFileSync(
      existingFile,
      'keep this file\n',
    )

    expect(removeOldLayout({ home })).toBe(4)

    expect(existsSync(old)).toBe(false)
    expect(readFileSync(
      existingFile,
      'utf8',
    )).toBe('keep this file\n')
    expect(readFileSync(
      join(
        folder,
        'worker.log',
      ),
      'utf8',
    )).toBe('note: hi\nnote: written after the move\n')
    expect(statSync(join(
      folder,
      'worker.log',
    )).ino).toBe(statSync(join(
      runtime,
      'worker.log',
    )).ino)
    expect(readFileSync(
      join(
        runtime,
        'task.log',
      ),
      'utf8',
    )).toBe(readFileSync(
      join(
        folder,
        'task.log',
      ),
      'utf8',
    ))
    expect(statSync(join(
      folder,
      'task.log',
    )).ino).toBe(statSync(join(
      runtime,
      'task.log',
    )).ino)
  },
)

test(
  'cleanup stops on a file, also a derived one, or a task that exists only in the old place and removes nothing',
  () => {
    const home = migrated()

    for (const name of [
      'scratch-notes.md',
      'state.json',
    ]) {
      const path = join(
        home,
        'titans/a/tasks/in-project',
        name,
      )
      writeFileSync(
        path,
        'written after the move\n',
      )
      expect(() => removeOldLayout({ home })).toThrow(`${name} exists only in the old place`)
      expect(readFileSync(
        path,
        'utf8',
      )).toBe('written after the move\n')
      expect(existsSync(join(
        home,
        'titans/a/tasks/in-project/task.log',
      ))).toBe(true)
      expect(existsSync(join(
        home,
        'memory/projects/off-finance.md',
      ))).toBe(true)
      rmSync(path)
    }

    oldTask({
      home,
      titan: 'a',
      task: 'never-copied',
      project: 'Off Finance',
    })
    expect(() => removeOldLayout({ home })).toThrow(/the originals changed: .*never-copied/)
    expect(existsSync(join(
      home,
      'titans/a/tasks/never-copied/task.log',
    ))).toBe(true)
    expect(existsSync(join(
      home,
      'titans/a/tasks/in-project/task.log',
    ))).toBe(true)
    expect(existsSync(join(
      home,
      'memory/projects/off-finance.md',
    ))).toBe(true)
  },
)

test(
  'cleanup preserves files when a copied directory links to the old directory',
  () => {
    const home = oldHome()
    const old = join(
      home,
      'titans/a/tasks/in-project/notes',
    )
    mkdirSync(old)
    writeFileSync(
      join(
        old,
        'note.md',
      ),
      'only old\n',
    )
    copyIntoNewLayout({ home })
    switchHomeFormat({ home })
    const copy = join(
      home,
      'projects/off-finance/tasks/in-project/notes',
    )
    rmSync(
      copy,
      { recursive: true },
    )
    symlinkSync(
      old,
      copy,
      'dir',
    )

    expect(() => removeOldLayout({ home })).toThrow(/note\.md exists only in the old place/)
    expect(readFileSync(
      join(
        old,
        'note.md',
      ),
      'utf8',
    )).toBe('only old\n')
  },
)

test(
  'cleanup refuses a shorter runtime worker log and preserves both histories',
  () => {
    const home = migrated()
    const old = join(
      home,
      'titans/a/tasks/in-project/worker.log',
    )
    const copy = join(
      home,
      'projects/off-finance/tasks/in-project/worker.log',
    )
    const runtime = join(
      home,
      'runtime/tasks/in-project',
    )
    mkdirSync(
      runtime,
      { recursive: true },
    )
    linkSync(
      old,
      join(
        runtime,
        'worker.log',
      ),
    )
    appendFileSync(
      copy,
      'new history\n',
    )

    expect(() => removeOldLayout({ home })).toThrow(/runtime worker\.log and the new worker\.log cannot be joined/)
    expect(readFileSync(
      old,
      'utf8',
    )).toBe('note: hi\n')
    expect(readFileSync(
      copy,
      'utf8',
    )).toBe('note: hi\nnew history\n')
  },
)

test(
  'cleanup refuses a changed copy and a runtime worker.log that is not an exact beginning of the new one',
  () => {
    const home = migrated()
    const old = join(
      home,
      'titans/a/tasks/in-project',
    )
    writeFileSync(
      join(
        newFolder({
          home,
          task: 'in-project',
        }),
        'worker.log',
      ),
      'a different history\n',
    )

    expect(() => removeOldLayout({ home })).toThrow(/worker\.log differs from its copy/)
    expect(existsSync(old)).toBe(true)
  },
)

const CUT_LINE = '{"n":3,"at":"2026-11-21T03:00:01.000Z","by":"own'

test(
  'a move to another Titan cut half-way is finished instead of blocking the switch',
  () => {
    const home = oldHome()
    const log = join(
      home,
      'titans/a/tasks/in-project/task.log',
    )
    appendFileSync(
      log,
      `${JSON.stringify({
        n: 2,
        at: AT,
        by: 'owner',
        t: 'moved',
        id: 'move-to-b',
        from: 'a',
        to: 'b',
      })}\n`,
    )

    expect(migrateOldLayout({ home })).toBe(true)
    expect(readHomeFiles({ home }).get('b')?.tasks['in-project']?.issue).toBeUndefined()
    expect(readHomeFiles({ home }).get('b')?.tasks).toHaveProperty('in-project')
  },
)

test(
  'cleanup removes an original whose half-written last line its copy left out, once the copy has grown',
  () => {
    const home = oldHome()
    const from = join(
      home,
      'titans/a/tasks/in-project',
    )
    appendFileSync(
      join(
        from,
        'task.log',
      ),
      CUT_LINE,
    )
    migrateOldLayout({ home })
    const copy = readManifest({ home })?.items.find(item => item.task === 'in-project')

    if (!copy) {
      throw new Error('Expected the task in the migration plan')
    }

    const runtime = join(
      home,
      'runtime/tasks/in-project',
    )
    mkdirSync(
      runtime,
      { recursive: true },
    )
    linkSync(
      join(
        from,
        'task.log',
      ),
      join(
        runtime,
        'task.log',
      ),
    )
    appendFileSync(
      join(
        copy.to,
        'task.log',
      ),
      line({
        n: 2,
        id: 'after-the-move',
        event: { type: 'task.note' },
      }),
    )
    expect(removeOldLayout({ home })).toBe(4)
    expect(existsSync(from)).toBe(false)
    expect(readFileSync(join(
      runtime,
      'task.log',
    ))).toEqual(readFileSync(join(
      copy.to,
      'task.log',
    )))
  },
)

test(
  'a memory file that was there before is never replaced, however often the server starts',
  () => {
    const home = oldHome()
    const memory = join(
      home,
      'projects/off-finance/memory.md',
    )
    mkdirSync(
      join(
        memory,
        '..',
      ),
      { recursive: true },
    )
    writeFileSync(
      memory,
      'written by hand\n',
    )

    for (const start of [
      'first',
      'second',
    ]) {
      expect(
        () => migrateOldLayout({ home }),
        start,
      ).toThrow(/differs/)
    }

    expect(readFileSync(
      memory,
      'utf8',
    )).toBe('written by hand\n')
  },
)

const serveOldHome = async ({ beforeStart }: {
  beforeStart({
    home,
    original,
  }: {
    home: string
    original: string
  }): void
}) => {
  const previousHome = process.env.OTHRYS_HOME
  const home = mkdtempSync(join(
    tmpdir(),
    'old-',
  ))
  process.env.OTHRYS_HOME = home
  onTestFinished(() => {
    process.env.OTHRYS_HOME = previousHome
  })
  const othrys = await startOthrys()
  onTestFinished(() => othrys.stop())
  const titan = await othrys.titan()
  const { card } = await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--title',
      'Drafted',
    ],
  })
  await titan.owner({
    args: [
      'task',
      'rename',
      card.id,
      '--title',
      'Written on v0.5.0',
    ],
  })
  const old = join(
    home,
    'titans',
    titan.id,
    'tasks',
    card.id,
  )
  const original = join(
    old,
    'task.log',
  )
  await othrys.restart({
    whileStopped: async () => {
      await closeNativeHomes()
      const copy = taskFolder({
        home,
        task: card.id,
      })
      mkdirSync(
        join(
          old,
          '..',
        ),
        { recursive: true },
      )
      renameSync(
        copy,
        old,
      )
      rmSync(
        join(
          old,
          'owner',
        ),
        { force: true },
      )
      writeFileSync(
        join(
          home,
          'home-format.json',
        ),
        JSON.stringify({ version: 1 }),
      )
      beforeStart({
        home,
        original,
      })
    },
    restored: titan,
  })

  return {
    title: async () => (await titan.task({ key: card.id })).title as string,
    original,
    home,
  }
}

test(
  'the server starts on a v0.5.0 home whose task log ends in a half-written line, which stays in the original',
  async () => {
    const {
      title,
      original,
    } = await serveOldHome({
      beforeStart: ({ original: log }) => appendFileSync(
        log,
        CUT_LINE,
      ),
    })

    expect(await title()).toBe('Written on v0.5.0')
    expect(readFileSync(
      original,
      'utf8',
    ).endsWith(CUT_LINE)).toBe(true)
  },
)

test(
  'the server starts on a v0.5.0 home an earlier try left stuck',
  async () => {
    const {
      title,
      original,
    } = await serveOldHome({
      beforeStart: ({
        home,
        original: log,
      }) => {
        const whole = readFileSync(
          log,
          'utf8',
        )
        const manifest = copyIntoNewLayout({ home })
        appendFileSync(
          log,
          CUT_LINE,
        )
        manifest.items[0]!.sha = createHash('sha256').update(whole + CUT_LINE)
          .digest('hex')
        writeFileSync(
          join(
            home,
            'migrations/projects-as-folders/manifest.json',
          ),
          JSON.stringify(manifest),
        )
      },
    })

    expect(await title()).toBe('Written on v0.5.0')
    expect(readFileSync(
      original,
      'utf8',
    ).endsWith(CUT_LINE)).toBe(true)
  },
)

test(
  'the server starts on a v0.5.0 home that was used again after a failed try',
  async () => {
    const {
      title,
      home: served,
    } = await serveOldHome({
      beforeStart: ({
        home,
        original,
      }) => {
        const whole = readFileSync(
          original,
          'utf8',
        )
        const lastLine = whole.trimEnd().lastIndexOf('\n') + 1
        writeFileSync(
          original,
          whole.slice(
            0,
            lastLine,
          ),
        )
        copyIntoNewLayout({ home })
        writeFileSync(
          original,
          whole,
        )
      },
    })

    expect(await title()).toBe('Written on v0.5.0')
    const migrations = join(
      served,
      'migrations/projects-as-folders',
    )
    const setAside = readdirSync(migrations).filter(name => name.startsWith('earlier-try-'))
    expect(setAside).toHaveLength(1)
    expect(readdirSync(join(
      migrations,
      setAside[0]!,
    ))).toHaveLength(2)
  },
)
