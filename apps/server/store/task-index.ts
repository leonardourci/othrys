import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { TitanError } from './errors.ts'
import { privateDir, replaceFile, syncDirectory } from './storage.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { projectFolderName } from '#projects/folder-name.ts'

export { projectFolderName } from '#projects/folder-name.ts'

export const COMPONENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/
const OWNER_FILE = 'owner'
const MOVED_MARKER = 'moved'
const OUTPUTS_FOLDER = 'outputs'
const WORKER_LOG = 'worker.log'
const FIRST_LINE_CHUNK_BYTES = 16 * 1024
export const SUBTASKS_FOLDER = 'subtasks'
const FOLDER_STAMP = /^\d{4}-\d{2}-\d{2}-\d{4}--(.+)$/
const TASK_PREFIX = 'task-'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

interface Placed {
  dir: string
  titan: string
}

interface CarriedTask {
  task: string
  titan: string
  dir: string
}

type TaskIndex = Map<string, Placed | undefined>
const indexes = new Map<string, TaskIndex>()

export function taskFolderName({
  task,
  at,
}: {
  task: string
  at: string
}): string {
  const uuid = task.slice(TASK_PREFIX.length)
  const namedByUuid = task.startsWith(TASK_PREFIX) && UUID.test(uuid)

  if (!namedByUuid) {
    return task
  }

  const createdUtc = new Date(at).toISOString()
  const day = createdUtc.slice(
    0,
    10,
  )
  const clock = createdUtc.slice(
    11,
    16,
  )
    .replace(
      ':',
      '',
    )

  return `${day}-${clock}--${uuid}`
}

export function taskIdOfFolder({ name }: { name: string }): string {
  const suffix = FOLDER_STAMP.exec(name)?.[1]

  if (!suffix) {
    return name
  }

  return UUID.test(suffix) ? `${TASK_PREFIX}${suffix}` : name
}

export const projectTasksDir = ({
  home,
  project,
}: {
  home: string
  project: string
}) => join(
  resolve(home),
  'projects',
  projectFolderName({ name: project }),
  'tasks',
)

const IDEAS_COLUMN = 'ideas'

export const ideasDir = ({ home }: { home: string }) => projectTasksDir({
  home,
  project: IDEAS_COLUMN,
})

export const legacyIdeasDir = ({
  home,
  titan,
}: {
  home: string
  titan: string
}) => join(
  resolve(home),
  'titans',
  titan,
  'ideas',
)

function folders({
  dir,
  rule = COMPONENT,
}: {
  dir: string
  rule?: RegExp
}): string[] {
  const directory = lstatSync(
    dir,
    { throwIfNoEntry: false },
  )

  if (!directory?.isDirectory()) {
    return []
  }

  return readdirSync(
    dir,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory() && rule.test(entry.name))
    .map(entry => entry.name)
}

function firstLine({ path }: { path: string }): string {
  const fd = openSync(
    path,
    'r',
  )
  const chunk = Buffer.alloc(FIRST_LINE_CHUNK_BYTES)
  let text = ''

  try {
    let read: number

    do {
      read = readSync(
        fd,
        chunk,
        0,
        chunk.length,
        null,
      )
      text += chunk.toString(
        'utf8',
        0,
        read,
      )
    } while (read > 0 && !text.includes('\n'))

    return text.split('\n')[0] ?? ''
  } finally {
    closeSync(fd)
  }
}

function ownerOf({ dir }: { dir: string }): string | undefined {
  const owner = join(
    dir,
    OWNER_FILE,
  )
  const entry = lstatSync(
    owner,
    { throwIfNoEntry: false },
  )

  if (entry) {
    const saved = entry.isFile() ? readFileSync(
      owner,
      'utf8',
    ).trim() : ''

    if (TITAN_ID.test(saved)) {
      return saved
    }

    throw new TitanError({
      code: 'LOG_CORRUPT',
      message: `Invalid task owner in ${dir}`,
    })
  }

  const path = join(
    dir,
    'task.log',
  )

  try {
    if (!lstatSync(
      path,
      { throwIfNoEntry: false },
    )?.isFile()) {
      return undefined
    }

    const titan = JSON.parse(firstLine({ path }))?.event?.titanId

    if (typeof titan === 'string' && TITAN_ID.test(titan)) {
      return titan
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code

    if (!(error instanceof SyntaxError) && code !== 'ENOENT' && code !== 'EISDIR' && code !== 'EACCES') {
      throw error
    }

    return undefined
  }

  return undefined
}

function isMovedStub({ dir }: { dir: string }): boolean {
  const marker = lstatSync(
    join(
      dir,
      MOVED_MARKER,
    ),
    { throwIfNoEntry: false },
  )

  if (!marker?.isFile()) {
    return false
  }

  return readdirSync(dir).every(name => name === MOVED_MARKER || name === 'worker.log')
}

export function isSubtaskFolder({ dir }: { dir: string }): boolean {
  return basename(dirname(dir)) === SUBTASKS_FOLDER
}

function taskFoldersIn({
  dir,
  sync,
}: {
  dir: string
  sync: boolean
}): string[] {
  const names = folders({ dir })

  if (sync && (names.length || lstatSync(
    dir,
    { throwIfNoEntry: false },
  ))) {
    syncDirectory({ dir })
  }

  return names
}

const isStray = ({ dir }: { dir: string }) => [
  OWNER_FILE,
  'task.log',
].every(name => !lstatSync(
  join(
    dir,
    name,
  ),
  { throwIfNoEntry: false },
))

function unusedPath({ path }: { path: string }): string {
  let unused = path

  for (let copy = 2; lstatSync(
    unused,
    { throwIfNoEntry: false },
  ); copy += 1) {
    unused = `${path}.${copy}`
  }

  return unused
}

function adoptStrayFiles({
  stray,
  dir,
}: {
  stray: string
  dir: string
}): void {
  const outputs = join(
    stray,
    OUTPUTS_FOLDER,
  )
  const hasOutputs = lstatSync(
    outputs,
    { throwIfNoEntry: false },
  )?.isDirectory() === true
  const reports = existsSync(join(
    stray,
    WORKER_LOG,
  ))
  const files = [
    ...readdirSync(stray).filter(name => name !== WORKER_LOG
      && !(name === OUTPUTS_FOLDER && hasOutputs)),
    ...hasOutputs ? readdirSync(outputs).map(name => join(
      OUTPUTS_FOLDER,
      name,
    )) : [],
  ]

  if (hasOutputs) {
    mkdirSync(
      join(
        dir,
        OUTPUTS_FOLDER,
      ),
      {
        recursive: true,
        mode: 0o700,
      },
    )
  }

  for (const file of files) {
    renameSync(
      join(
        stray,
        file,
      ),
      unusedPath({
        path: join(
          dir,
          file,
        ),
      }),
    )
  }

  if (hasOutputs) {
    rmdirSync(outputs)
    syncDirectory({
      dir: join(
        dir,
        OUTPUTS_FOLDER,
      ),
    })
  }

  if (reports) {
    writeFileSync(
      join(
        stray,
        MOVED_MARKER,
      ),
      `${dir}\n`,
    )
  } else {
    rmdirSync(stray)
  }

  syncDirectory({ dir })
  syncDirectory({ dir: dirname(stray) })
}

function indexFolder({
  found,
  dir,
  owner,
  sync,
}: {
  found: TaskIndex
  dir: string
  owner?: string
  sync: boolean
}): string | undefined {
  if (isMovedStub({ dir })) {
    return undefined
  }

  const task = taskIdOfFolder({ name: basename(dir) })

  const placed = found.get(task)

  if (placed && isStray({ dir })) {
    if (sync) {
      adoptStrayFiles({
        stray: dir,
        dir: placed.dir,
      })
    }

    return undefined
  }

  if (found.has(task)) {
    throw new TitanError({
      message: `task id in two folders: ${task}`,
      code: 'CONFLICT',
    })
  }

  const titan = ownerOf({ dir }) ?? owner

  found.set(
    task,
    titan ? {
      dir,
      titan,
    } : undefined,
  )

  return titan
}

export function indexTaskFolders({
  home,
  sync = false,
}: {
  home: string
  sync?: boolean
}): void {
  const root = resolve(home)
  const found: TaskIndex = new Map()
  const projects = join(
    root,
    'projects',
  )
  const titans = join(
    root,
    'titans',
  )
  const roots: {
    parent: string
    owner?: string
  }[] = [
    ...folders({ dir: projects }).map(project => ({
      parent: join(
        projects,
        project,
        'tasks',
      ),
    })),
    ...folders({
      dir: titans,
      rule: TITAN_ID,
    }).map(titan => ({
      parent: legacyIdeasDir({
        home,
        titan,
      }),
      owner: titan,
    })),
  ]

  for (const {
    parent,
    owner,
  } of roots) {
    for (const name of taskFoldersIn({
      dir: parent,
      sync,
    })) {
      const dir = join(
        parent,
        name,
      )
      const titan = indexFolder({
        found,
        dir,
        owner,
        sync,
      })
      const subtasks = join(
        dir,
        SUBTASKS_FOLDER,
      )

      for (const child of taskFoldersIn({
        dir: subtasks,
        sync,
      })) {
        indexFolder({
          found,
          dir: join(
            subtasks,
            child,
          ),
          owner: titan,
          sync,
        })
      }
    }
  }

  indexes.set(
    root,
    found,
  )
}

const roots = new Map<string, string>()

// Every path of every task asks for its home, so each home is resolved once.
function rootOf({ home }: { home: string }): string {
  const known = roots.get(home)

  if (known !== undefined) {
    return known
  }

  const root = resolve(home)
  roots.set(
    home,
    root,
  )

  return root
}

function indexOf({ home }: { home: string }): TaskIndex {
  const root = resolve(home)
  const existing = indexes.get(root)

  if (existing) {
    return existing
  }

  const created: TaskIndex = new Map()
  indexes.set(
    root,
    created,
  )

  return created
}

export function placeTask({
  home,
  task,
  dir,
  titan,
}: {
  home: string
  task: string
  dir: string
  titan: string
}): void {
  replaceFile({
    path: join(
      dir,
      OWNER_FILE,
    ),
    text: `${titan}\n`,
  })
  indexOf({ home }).set(
    task,
    {
      dir,
      titan,
    },
  )
}

export const hasTaskFolder = ({
  home,
  task,
}: {
  home: string
  task: string
}): boolean => indexes.get(rootOf({ home }))?.has(task) ?? false

export const indexedTaskFolder = ({
  home,
  task,
}: {
  home: string
  task: string
}): string | undefined => indexes.get(rootOf({ home }))?.get(task)?.dir

export const indexedTaskOwner = ({
  home,
  task,
}: {
  home: string
  task: string
}): string | undefined => indexes.get(rootOf({ home }))?.get(task)?.titan

export const indexedTasksOf = ({
  home,
  titan,
}: {
  home: string
  titan: string
}): string[] => [...indexes.get(rootOf({ home })) ?? []]
  .filter(([
    , placed,
  ]) => placed?.titan === titan)
  .map(([task]) => task)

export const taskFolderIn = ({
  titanDir,
  task,
}: {
  titanDir: string
  task: string
}): string => indexedTaskFolder({
  home: join(
    titanDir,
    '..',
    '..',
  ),
  task,
}) ?? join(
  titanDir,
  'ideas',
  task,
)

export function requireLayoutDirectories({
  home,
  dir,
}: {
  home: string
  dir: string
}): void {
  const root = resolve(home)

  for (let path = resolve(dir); path !== root; path = dirname(path)) {
    const entry = lstatSync(
      path,
      { throwIfNoEntry: false },
    )

    if (entry && !entry.isDirectory()) {
      throw new TitanError({
        code: 'LOG_CORRUPT',
        message: `not a file-store directory: ${path}`,
      })
    }

    if (dirname(path) === path) {
      throw new TitanError({
        code: 'INVALID_ID',
        message: `directory outside the home: ${dir}`,
      })
    }
  }
}

function moveSubtaskEntries({
  index,
  from,
  to,
}: {
  index: TaskIndex
  from: string
  to: string
}): CarriedTask[] {
  const carried: CarriedTask[] = []

  for (const [
    task,
    placed,
  ] of index) {
    if (placed?.dir.startsWith(`${from}${sep}`)) {
      const dir = join(
        to,
        relative(
          from,
          placed.dir,
        ),
      )
      carried.push({
        task,
        titan: placed.titan,
        dir,
      })
      index.set(
        task,
        {
          ...placed,
          dir,
        },
      )
    }
  }

  return carried
}

export function relocateTaskFolder({
  home,
  task,
  project,
}: {
  home: string
  task: string
  project?: string
}): {
  from: string
  to: string
  carried: CarriedTask[]
} | undefined {
  const placed = indexes.get(rootOf({ home }))?.get(task)

  if (!placed || isSubtaskFolder({ dir: placed.dir })) {
    return undefined
  }

  const parent = project ? projectTasksDir({
    home,
    project,
  }) : ideasDir({ home })
  const to = join(
    parent,
    basename(placed.dir),
  )

  if (to === placed.dir) {
    return undefined
  }

  requireLayoutDirectories({
    home,
    dir: to,
  })
  privateDir({
    dir: parent,
    durable: true,
  })

  if (isMovedStub({ dir: to })) {
    rmSync(
      to,
      {
        recursive: true,
        force: true,
      },
    )
  }

  if (existsSync(to)) {
    throw new TitanError({
      message: `task folder already exists: ${to}`,
      code: 'CONFLICT',
    })
  }

  renameSync(
    placed.dir,
    to,
  )
  const index = indexOf({ home })
  index.set(
    task,
    {
      dir: to,
      titan: placed.titan,
    },
  )
  const carried = moveSubtaskEntries({
    index,
    from: placed.dir,
    to,
  })
  mkdirSync(
    placed.dir,
    { mode: 0o700 },
  )
  writeFileSync(
    join(
      placed.dir,
      MOVED_MARKER,
    ),
    `${to}\n`,
  )

  const report = join(
    to,
    'worker.log',
  )

  if (!lstatSync(
    report,
    { throwIfNoEntry: false },
  )) {
    writeFileSync(
      report,
      '',
      {
        flag: 'wx',
        mode: 0o600,
      },
    )
  }

  linkSync(
    report,
    join(
      placed.dir,
      'worker.log',
    ),
  )
  syncDirectory({ dir: to })
  syncDirectory({ dir: placed.dir })
  syncDirectory({ dir: parent })
  syncDirectory({ dir: dirname(placed.dir) })

  return {
    from: placed.dir,
    to,
    carried,
  }
}
