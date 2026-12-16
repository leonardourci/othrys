import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { TITAN_ID } from '#titan/identity.ts'
import { TitanError } from './errors.ts'
import { readHomeFiles } from './file-home.ts'
import { COMPONENT, ideasDir, projectFolderName, projectTasksDir } from './task-index.ts'
import { privateDir, replaceFile } from './storage.ts'

export const NEW_LAYOUT_FORMAT = 2
const SAVE_EVERY = 25

interface Item {
  task: string
  titan: string
  from: string
  to: string
  sha: string
  copied: boolean
}

interface MemoryItem {
  from: string
  to: string
  sha: string
}

interface Manifest {
  version: 1
  items: Item[]
  memory: MemoryItem[]
}

const manifestPath = ({ home }: { home: string }) => join(
  resolve(home),
  'migrations',
  'projects-as-folders',
  'manifest.json',
)

const directories = ({ dir }: { dir: string }) => existsSync(dir)
  ? readdirSync(
    dir,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory())
    .map(entry => entry.name)
  : []

export function hasOldTaskFolders({ home }: { home: string }): boolean {
  const titans = join(
    resolve(home),
    'titans',
  )

  return directories({ dir: titans }).some(titan => directories({
    dir: join(
      titans,
      titan,
      'tasks',
    ),
  }).length > 0)
}

function finalProject({ log }: { log: string }): string | undefined {
  const lines = readFileSync(
    log,
    'utf8',
  ).split('\n')
  const first = JSON.parse(lines[0] ?? '{}')
  let project: unknown = first.event?.data?.project ?? first.project

  for (const line of lines) {
    if (line.includes('"task.project"')) {
      const event = JSON.parse(line).event

      if (event?.type === 'task.project') {
        project = event.data?.after ?? undefined
      }
    }
  }

  return typeof project === 'string' && project ? project : undefined
}

function sha({ path }: { path: string }): string {
  return createHash('sha256').update(readFileSync(path))
    .digest('hex')
}

function plan({ home }: { home: string }): Manifest {
  const root = resolve(home)
  const titans = join(
    root,
    'titans',
  )
  const items: Item[] = []
  const seen = new Set<string>()

  for (const titan of directories({ dir: titans }).filter(id => TITAN_ID.test(id))
    .sort()) {
    const tasks = join(
      titans,
      titan,
      'tasks',
    )

    for (const task of directories({ dir: tasks }).filter(id => COMPONENT.test(id))
      .sort()) {
      if (seen.has(task)) {
        throw new TitanError({
          message: `task id in two Titan folders: ${task}`,
          code: 'CONFLICT',
        })
      }

      seen.add(task)
      const from = join(
        tasks,
        task,
      )
      const project = finalProject({
        log: join(
          from,
          'task.log',
        ),
      })
      items.push({
        task,
        titan,
        from,
        to: join(
          project ? projectTasksDir({
            home,
            project,
          }) : ideasDir({
            home,
            titan,
          }),
          task,
        ),
        sha: sha({
          path: join(
            from,
            'task.log',
          ),
        }),
        copied: false,
      })
    }
  }

  const files = ({ dir }: { dir: string }) => existsSync(dir)
    ? readdirSync(dir).filter(name => name.endsWith('.md'))
    : []
  const memoryItems: Omit<MemoryItem, 'sha'>[] = [
    ...files({
      dir: join(
        root,
        'memory',
        'projects',
      ),
    }).map(name => ({
      from: join(
        root,
        'memory',
        'projects',
        name,
      ),
      to: join(
        root,
        'projects',
        projectFolderName({
          name: name.slice(
            0,
            -3,
          ),
        }),
        'memory.md',
      ),
    })),
    ...files({
      dir: join(
        root,
        'memory',
        'titans',
      ),
    }).map(name => ({
      from: join(
        root,
        'memory',
        'titans',
        name,
      ),
      to: join(
        titans,
        name.slice(
          0,
          -3,
        ),
        'memory.md',
      ),
    })),
  ]

  return {
    version: 1,
    items,
    memory: memoryItems.map(item => ({
      ...item,
      sha: sha({ path: item.from }),
    })),
  }
}

const save = ({
  home,
  manifest,
}: {
  home: string
  manifest: Manifest
}) => {
  privateDir({
    dir: join(
      resolve(home),
      'migrations',
      'projects-as-folders',
    ),
  })
  replaceFile({
    path: manifestPath({ home }),
    text: `${JSON.stringify(manifest)}\n`,
  })
}

const sameLog = ({
  item,
  dir,
}: {
  item: Item
  dir: string
}) => sha({
  path: join(
    dir,
    'task.log',
  ),
}) === item.sha

export function readManifest({ home }: { home: string }): Manifest | undefined {
  return existsSync(manifestPath({ home }))
    ? JSON.parse(readFileSync(
      manifestPath({ home }),
      'utf8',
    )) as Manifest
    : undefined
}

export function copyIntoNewLayout({ home }: { home: string }): Manifest {
  const manifest = readManifest({ home }) ?? plan({ home })
  save({
    home,
    manifest,
  })
  let sinceSave = 0

  for (const item of manifest.items.filter(candidate => !candidate.copied)) {
    if (!existsSync(item.to)) {
      const staged = `${item.to}.migrating`
      privateDir({
        dir: join(
          item.to,
          '..',
        ),
      })
      rmSync(
        staged,
        {
          recursive: true,
          force: true,
        },
      )
      cpSync(
        item.from,
        staged,
        { recursive: true },
      )
      replaceFile({
        path: join(
          staged,
          'owner',
        ),
        text: `${item.titan}\n`,
      })
      renameSync(
        staged,
        item.to,
      )
    } else if (!sameLog({
      item,
      dir: item.to,
    })) {
      throw new TitanError({
        message: `${item.to} exists and differs from ${item.from}`,
        code: 'CONFLICT',
      })
    }

    item.copied = true
    sinceSave += 1

    if (sinceSave === SAVE_EVERY) {
      save({
        home,
        manifest,
      })
      sinceSave = 0
    }
  }

  for (const {
    from,
    to,
  } of manifest.memory) {
    privateDir({
      dir: join(
        to,
        '..',
      ),
    })
    cpSync(
      from,
      to,
    )
  }

  save({
    home,
    manifest,
  })

  return manifest
}

export function verifyNewLayout({ home }: { home: string }): string[] {
  const manifest = readManifest({ home })

  if (!manifest) {
    return ['no manifest: run the copy first']
  }

  const problems: string[] = []
  const loaded = readHomeFiles({ home })

  for (const item of manifest.items) {
    if (!item.copied || !existsSync(item.to) || !sameLog({
      item,
      dir: item.to,
    })) {
      problems.push(`${item.task}: task log is not an exact copy`)
    } else if (!loaded.get(item.titan)?.tasks[item.task]) {
      problems.push(`${item.task}: not loaded under Titan ${item.titan}`)
    }
  }

  for (const {
    to,
    sha: expected,
  } of manifest.memory) {
    if (!existsSync(to) || sha({ path: to }) !== expected) {
      problems.push(`${to}: memory file differs`)
    }
  }

  return problems
}

export function removeOldLayout({ home }: { home: string }): number {
  const manifest = readManifest({ home })
  const problems = verifyNewLayout({ home })

  if (!manifest || problems.length) {
    throw new TitanError({
      message: `the new layout is not verified: ${problems[0] ?? 'no manifest'}`,
      code: 'VALIDATION_ERROR',
    })
  }

  for (const { from } of manifest.items) {
    rmSync(
      from,
      {
        recursive: true,
        force: true,
      },
    )
  }

  for (const { from } of manifest.memory) {
    rmSync(
      from,
      { force: true },
    )
  }

  return manifest.items.length
}

export function switchHomeFormat({ home }: { home: string }): void {
  const problems = verifyNewLayout({ home })

  if (problems.length) {
    throw new TitanError({
      message: `the new layout is not verified: ${problems[0]}`,
      code: 'VALIDATION_ERROR',
    })
  }

  const marker = join(
    resolve(home),
    'home-format.json',
  )

  if (existsSync(marker)) {
    cpSync(
      marker,
      join(
        resolve(home),
        'migrations',
        'projects-as-folders',
        'home-format.before.json',
      ),
    )
  }

  replaceFile({
    path: marker,
    text: `${JSON.stringify({ version: NEW_LAYOUT_FORMAT })}\n`,
  })
}

/** Runs at server start, under the server lock, so no other process is using the home. */
export function migrateOldLayout({ home }: { home: string }): boolean {
  if (!hasOldTaskFolders({ home })) {
    return false
  }

  copyIntoNewLayout({ home })
  switchHomeFormat({ home })

  return true
}
