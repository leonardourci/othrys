import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { copyIntoNewLayout, hasOldTaskFolders, migrateOldLayout, readManifest, removeOldLayout, switchHomeFormat, verifyNewLayout } from '#store/layout-migration.ts'
import { createTitanFiles } from '#store/file-home.ts'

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
    expect(hasOldTaskFolders({ home })).toBe(false)
    expect(verifyNewLayout({ home })).toEqual([])
  },
)

test(
  'a migration cut short resumes: a half-copied task is copied again and finished ones are kept',
  () => {
    const home = oldHome()
    const manifest = copyIntoNewLayout({ home })
    const cut = manifest.items[1]!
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
    mkdirSync(`${manifest.items[2]!.to}.migrating`)
    writeFileSync(
      join(
        `${manifest.items[2]!.to}.migrating`,
        'partial',
      ),
      'x',
    )
    manifest.items[2]!.copied = false
    writeFileSync(
      join(
        home,
        'migrations',
        'projects-as-folders',
        'manifest.json',
      ),
      JSON.stringify(manifest),
    )
    rmSyncFolder({ path: manifest.items[2]!.to })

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
  'nothing is switched while a task differs from its original',
  () => {
    const home = oldHome()
    const manifest = copyIntoNewLayout({ home })
    writeFileSync(
      join(
        manifest.items[0]!.to,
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
