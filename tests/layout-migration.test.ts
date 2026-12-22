import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { copyIntoNewLayout, hasOldTaskFolders, migrateOldLayout, readManifest, removeOldLayout, switchHomeFormat, verifyNewLayout } from '#store/layout-migration.ts'
import { createTitanFiles } from '#store/file-home.ts'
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
  'a copied task needs its owner file even when the created event names the same Titan',
  () => {
    const home = oldHome()
    copyIntoNewLayout({ home })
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

test(
  'nothing is switched while a task differs from its original',
  () => {
    const home = oldHome()
    copyIntoNewLayout({ home })
    writeFileSync(
      join(
        home,
        'projects/off-finance/tasks/in-project',
        'task.log',
      ),
      'changed\n',
    )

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
  'a corrupt Titan log blocks the switch even when its task logs load',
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
  },
)

test(
  'a task copied without a matching Titan log cannot switch the home',
  () => {
    const home = oldHome()
    rmSync(join(
      home,
      'titans/a/titan.log',
    ))
    expect(() => migrateOldLayout({ home })).toThrow(/not verified/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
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
  'a byte-identical task with a corrupt interior record blocks the switch (snapshot present: $withSnapshot)',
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

    expect(() => migrateOldLayout({ home })).toThrow(/not verified/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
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
  'migration and cleanup preserve the original when the copied $name is missing',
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
    copyIntoNewLayout({ home })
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
  'a preexisting activity log with no original blocks the switch',
  () => {
    const home = oldHome()
    copyIntoNewLayout({ home })
    writeFileSync(
      join(
        home,
        'projects/off-finance/tasks/in-project/activity.log',
      ),
      'unrelated history\n',
    )

    expect(() => switchHomeFormat({ home })).toThrow(/not verified/)
    expect(existsSync(join(
      home,
      'home-format.json',
    ))).toBe(false)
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
  'cleanup preserves originals edited after the switch',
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
  'cleanup stops on a file that exists only in the old place and removes nothing',
  () => {
    const home = migrated()
    writeFileSync(
      join(
        home,
        'titans/a/tasks/in-project/scratch-notes.md',
      ),
      'written after the move\n',
    )

    expect(() => removeOldLayout({ home })).toThrow(/scratch-notes\.md exists only in the old place/)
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
  'cleanup preserves a derived file that exists only in the old place',
  () => {
    const home = migrated()
    const original = join(
      home,
      'titans/a/tasks/in-project/state.json',
    )
    writeFileSync(
      original,
      'old state\n',
    )

    expect(() => removeOldLayout({ home })).toThrow(/state\.json exists only in the old place/)
    expect(readFileSync(
      original,
      'utf8',
    )).toBe('old state\n')
  },
)

test(
  'cleanup preserves old memory when its destination has different content',
  () => {
    const home = migrated()
    const original = join(
      home,
      'memory/projects/off-finance.md',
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
      original,
      'utf8',
    )).toBe('finance notes\n')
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
