import { closeSync, existsSync, lstatSync, openSync, readdirSync, readlinkSync, readSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { titanIds } from '#store/home-migration.ts'
import type { ProgramsInUse } from '#app/process-paths.ts'
import { loadTitan } from '#store/store.ts'
import { anotherTaskUsesCopy, copiesDir } from '#projects/copy-pool.ts'
import { git } from '#projects/git.ts'
import { canonical, othrysHome, taskRuntimeDir, within } from '#store/paths.ts'
import type { Card } from './model.ts'
import type { RunQuietly } from './run-quietly.ts'
import { taskDone } from './select.ts'
import { tempFolderName, tempFolderPath } from './temp-folder.ts'
import { unsavedWork } from './unsaved-work.ts'

const PACKAGES = 'node_modules'
const BUILDS = [
  'dist',
  'build',
  'target',
  'coverage',
  '.next',
  '.vite',
  '.cache',
  'DerivedData',
]
const CACHE_MARK = 'CACHEDIR.TAG'
// KEEP: the first line of the mark, from https://bford.info/cachedir/.
const CACHE_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55'
const PYTHON_MARK = 'pyvenv.cfg'
const LINKING_FOLDERS = [
  'documents',
  'memory',
  'projects',
  'titans',
]
const LINKING_FILES = [
  '*.md',
  '*.html',
  'task.json',
  'worker.log',
]
export const REMOVING = /\.[a-f0-9-]{36}\.removing$/
const KIB = 1024
const OUTSIDE_GIT = 'fatal: not a git repository (or any'

type LeftoverKind = 'packages' | 'build' | 'cache' | 'python environment' | 'clone' | 'temp files' | 'cut-off cleanup'

export interface Leftover {
  path: string
  kind: LeftoverKind
  bytes: number
  keep?: string
  checkouts: string[]
}

export interface TaskFolder {
  path: string
  link: string
  // KEEP: linkStart is shared by all folders of one sort, because grep takes minutes with a pattern per task.
  linkStart: string
  temp: boolean
}

const isDirectory = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
)?.isDirectory() === true

export const isClone = ({ path }: { path: string }): boolean => isDirectory({
  path: join(
    path,
    '.git',
  ),
})

function runtimeFolder({ task }: { task: string }): TaskFolder {
  const path = taskRuntimeDir({ task })

  return {
    path: canonical({ path }) ?? path,
    link: `/${task}/`,
    linkStart: task.startsWith('task-') ? '/task-' : `/${task}/`,
    temp: false,
  }
}

function sharedParentFolder({
  path,
  temp,
}: {
  path: string
  temp: boolean
}): TaskFolder {
  const parent = basename(dirname(path))

  return {
    path,
    link: `/${parent}/${basename(path)}/`,
    linkStart: `/${parent}/`,
    temp,
  }
}

// KEEP: a released copy belongs to the pool, whose packages make the next start fast, so only a flagged copy is listed.
export function taskFolders({ card }: { card: Card }): TaskFolder[] {
  const folders = [
    runtimeFolder({ task: card.id }),
    sharedParentFolder({
      path: tempFolderPath({ task: card.id }),
      temp: true,
    }),
  ]
  const copy = card.copy

  if (copy?.state === 'flagged' && copy.via === 'worktree') {
    const path = canonical({ path: copy.path }) ?? copy.path

    if (dirname(path) === copiesDir()) {
      folders.push(sharedParentFolder({
        path,
        temp: false,
      }))
    }
  }

  return folders.filter(isDirectory)
}

async function linksStarting({
  starts,
  runQuietly,
}: {
  starts: string[]
  runQuietly: RunQuietly
}): Promise<string> {
  const searched = LINKING_FOLDERS.map(name => join(
    othrysHome(),
    name,
  )).filter(existsSync)

  if (!starts.length || !searched.length) {
    return ''
  }

  try {
    return await runQuietly({
      command: 'grep',
      args: [
        '-rhF',
        ...LINKING_FILES.map(name => `--include=${name}`),
        ...starts.flatMap(start => [
          '-e',
          start,
        ]),
        ...searched,
      ],
    })
  } catch (error) {
    const noMatch = (error as { code?: unknown }).code === 1

    if (noMatch) {
      return ''
    }

    throw error
  }
}

export type LinksTo = ({ folders }: { folders: TaskFolder[] }) => Promise<string>

// KEEP: a search reads every document and task log, so the tasks of one pass share it.
export function searchLinksOnce({ runQuietly }: { runQuietly: RunQuietly }): LinksTo {
  const found = new Map<string, string>()

  return async ({ folders }) => {
    const starts = [...new Set(folders.map(({ linkStart }) => linkStart))]
    const missing = starts.filter(start => !found.has(start))
    const links = await linksStarting({
      starts: missing,
      runQuietly,
    })

    for (const start of missing) {
      found.set(
        start,
        links,
      )
    }

    return [...new Set(starts.map(start => found.get(start)))].join('\n')
  }
}

function linked({
  folder,
  path,
  aroundToo,
  links,
}: {
  folder: TaskFolder
  path: string
  aroundToo: boolean
  links: string
}): boolean {
  const linksInside = links.includes(`${folder.link}${relative(
    folder.path,
    path,
  )}`)

  if (linksInside || !aroundToo) {
    return linksInside
  }

  return links.split(folder.link).slice(1)
    .some(rest => {
      const link = /^[^\s"'`<>()[\]]+/.exec(rest)?.[0].replace(
        /[.,;:]+$/,
        '',
      )

      return link !== undefined && link !== '' && within({
        root: join(
          folder.path,
          link,
        ),
        path,
      })
    })
}

function isCache({ path }: { path: string }): boolean {
  const file = openSync(
    join(
      path,
      CACHE_MARK,
    ),
    'r',
  )

  try {
    const start = Buffer.alloc(CACHE_SIGNATURE.length)
    readSync(
      file,
      start,
    )

    return start.toString() === CACHE_SIGNATURE
  } finally {
    closeSync(file)
  }
}

function kindOf({ path }: { path: string }): LeftoverKind | undefined {
  const name = basename(path)

  if (!isDirectory({ path })) {
    return undefined
  }

  if (name === PACKAGES) {
    return 'packages'
  }

  if (existsSync(join(
    path,
    PYTHON_MARK,
  ))) {
    return 'python environment'
  }

  const marked = existsSync(join(
    path,
    CACHE_MARK,
  ))

  if (marked && isCache({ path })) {
    return 'cache'
  }

  return BUILDS.includes(name) ? 'build' : undefined
}

const RELEASE_REASON = 'it holds a phone app\'s release files'

// KEEP: crash reports of a published version can only be read with the files of that very build.
async function holdsReleaseFiles({
  path,
  runQuietly,
}: {
  path: string
  runQuietly: RunQuietly
}): Promise<boolean> {
  const found = await runQuietly({
    command: 'find',
    args: [
      path,
      '(',
      '-iname',
      '*.aab',
      '-o',
      '-iname',
      '*.ipa',
      '-o',
      '-name',
      'mapping.txt',
      ')',
      '-print',
      '-quit',
    ],
  })

  return found !== ''
}

const HOLDS_NOTHING_BUT_PACKAGES: LeftoverKind[] = [
  'packages',
  'python environment',
]

async function reasonToKeep({
  folder,
  path,
  kind,
  links,
  runQuietly,
}: {
  folder: TaskFolder
  path: string
  kind: LeftoverKind
  links: string
  runQuietly: RunQuietly
}): Promise<string | undefined> {
  // KEEP: lists tracked files and new files git does not ignore, so an empty list means nothing in the folder is work.
  const work = await git({
    cwd: dirname(path),
    args: [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      basename(path),
    ],
    // KEEP: a repository around the Othrys home says nothing about the task's own files.
    env: { GIT_CEILING_DIRECTORIES: dirname(folder.path) },
  })
  const outsideGit = !work.ok && work.err.startsWith(OUTSIDE_GIT)

  if (!work.ok && !outsideGit) {
    return 'git cannot read its checkout'
  }

  if (outsideGit && kind === 'build') {
    return 'no git checkout says it is a build'
  }

  if (work.out) {
    return 'git does not ignore it'
  }

  if (linked({
    folder,
    path,
    aroundToo: kind !== 'packages',
    links,
  })) {
    return 'a card or document links to it'
  }

  const onlyPackages = HOLDS_NOTHING_BUT_PACKAGES.includes(kind)

  if (!onlyPackages && await holdsReleaseFiles({
    path,
    runQuietly,
  })) {
    return RELEASE_REASON
  }

  const resultFiles = onlyPackages ? [] : [
    '-o',
    '-name',
    '*.log',
    '-o',
    '-iname',
    '*screenshot*',
  ]
  const result = await runQuietly({
    command: 'find',
    args: [
      path,
      '(',
      '-name',
      '.git',
      ...resultFiles,
      ')',
      '-print',
      '-quit',
    ],
  })

  return result ? 'it holds a checkout, log or screenshot' : undefined
}

export async function candidates({
  folder,
  runQuietly,
}: {
  folder: TaskFolder
  runQuietly: RunQuietly
}): Promise<string[]> {
  const builds = BUILDS.flatMap(name => [
    '-o',
    '-name',
    name,
  ]).slice(1)
  const found = await runQuietly({
    command: 'find',
    args: [
      folder.path,
      '-name',
      '.git',
      '-prune',
      '-print0',
      '-o',
      '-type',
      'd',
      '(',
      '-name',
      PACKAGES,
      '-o',
      '-name',
      '*.removing',
      ')',
      '-prune',
      '-print0',
      '-o',
      '-type',
      'd',
      '(',
      ...builds,
      ')',
      '-print0',
      '-o',
      '-type',
      'f',
      '(',
      '-name',
      CACHE_MARK,
      '-o',
      '-name',
      PYTHON_MARK,
      ')',
      '-print0',
    ],
  })
  const paths = found.split('\0').filter(Boolean)
    .map(path => [
      '.git',
      CACHE_MARK,
      PYTHON_MARK,
    ].includes(basename(path)) ? dirname(path) : path)

  return [...new Set(paths)].filter(path => path !== folder.path)
    .sort((
      left,
      right,
    ) => left.length - right.length)
}

async function checkoutsIn({
  path,
  runQuietly,
}: {
  path: string
  runQuietly: RunQuietly
}): Promise<{
  checkouts: string[]
  bare: boolean
}> {
  const found = await runQuietly({
    command: 'find',
    args: [
      path,
      '-type',
      'd',
      '-name',
      PACKAGES,
      '-prune',
      '-o',
      '-name',
      '.git',
      '-prune',
      '-print0',
      '-o',
      '-type',
      'd',
      '-name',
      'objects',
      '-print0',
    ],
  })
  const paths = found.split('\0').filter(Boolean)

  return {
    checkouts: paths.filter(found => basename(found) === '.git').map(found => dirname(found)),
    bare: paths.some(found => basename(found) === 'objects' && existsSync(join(
      dirname(found),
      'HEAD',
    ))),
  }
}

async function sizes({
  items,
  runQuietly,
}: {
  items: Omit<Leftover, 'bytes'>[]
  runQuietly: RunQuietly
}): Promise<Leftover[]> {
  if (!items.length) {
    return []
  }

  const listed = await runQuietly({
    command: 'du',
    args: [
      '-sk',
      ...items.map(({ path }) => path),
    ],
  })
  const kilobytes = new Map(listed.split('\n').filter(Boolean)
    .map(line => {
      const tab = line.indexOf('\t')

      return [
        line.slice(tab + 1),
        Number.parseInt(
          line,
          10,
        ),
      ]
    }))

  return items.map(item => ({
    ...item,
    bytes: (kilobytes.get(item.path) ?? 0) * KIB,
  }))
}

export async function leftoversIn({
  folder,
  links,
  runQuietly,
}: {
  folder: TaskFolder
  links: string
  runQuietly: RunQuietly
}): Promise<Leftover[]> {
  const items: Omit<Leftover, 'bytes'>[] = []

  const mayGo = async ({ path }: { path: string }) => {
    const kind = kindOf({ path })

    return kind !== undefined && await reasonToKeep({
      folder,
      path,
      kind,
      links,
      runQuietly,
    }) === undefined
  }

  const cloneReason = async ({ path }: { path: string }) => linked({
    folder,
    path,
    aroundToo: false,
    links,
  }) ? 'a card or document links to it' : unsavedWork({
      path,
      mayGo,
    })

  const tempReason = async ({
    path,
    checkouts,
    bare,
  }: {
    path: string
    checkouts: string[]
    bare: boolean
  }) => {
    if (linked({
      folder,
      path,
      aroundToo: false,
      links,
    })) {
      return 'a card or document links to it'
    }

    if (bare) {
      return 'it holds a git repository without a checkout'
    }

    for (const checkout of checkouts) {
      const reason = await unsavedWork({
        path: checkout,
        mayGo,
      })

      if (reason) {
        return `${relative(
          folder.path,
          checkout,
        )}: ${reason}`
      }
    }

    return await holdsReleaseFiles({
      path,
      runQuietly,
    }) ? RELEASE_REASON : undefined
  }

  if (folder.temp) {
    for (const name of readdirSync(folder.path)) {
      const path = join(
        folder.path,
        name,
      )
      const {
        checkouts,
        bare,
      } = await checkoutsIn({
        path,
        runQuietly,
      })
      items.push({
        path,
        kind: 'temp files',
        checkouts,
        keep: await tempReason({
          path,
          checkouts,
          bare,
        }),
      })
    }

    return sizes({
      items,
      runQuietly,
    })
  }

  for (const path of await candidates({
    folder,
    runQuietly,
  })) {
    const settledByParent = items.some(({
      path: root,
      keep,
    }) => (keep === undefined || keep === RELEASE_REASON) && within({
      root,
      path,
    }))

    if (settledByParent) {
      continue
    }

    if (REMOVING.test(path)) {
      items.push({
        path,
        kind: 'cut-off cleanup',
        checkouts: [],
      })
      continue
    }

    const kind = kindOf({ path })

    if (kind) {
      items.push({
        path,
        kind,
        checkouts: [],
        keep: await reasonToKeep({
          folder,
          path,
          kind,
          links,
          runQuietly,
        }),
      })
    } else if (isClone({ path })) {
      items.push({
        path,
        kind: 'clone',
        checkouts: [path],
        keep: await cloneReason({ path }),
      })
    }
  }

  return sizes({
    items,
    runQuietly,
  })
}

const linkedFromAnotherCopy = ({ folder }: { folder: TaskFolder }): boolean => {
  const copies = copiesDir()

  if (dirname(folder.path) !== copies) {
    return false
  }

  const otherCopies = readdirSync(
    copies,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory() && entry.name !== basename(folder.path))

  return otherCopies.some(({ name }) => {
    const packages = join(
      copies,
      name,
      PACKAGES,
    )
    const link = lstatSync(
      packages,
      { throwIfNoEntry: false },
    )?.isSymbolicLink()

    return link === true && within({
      root: folder.path,
      path: resolve(
        dirname(packages),
        readlinkSync(packages),
      ),
    })
  })
}

const anotherTaskUsesTemp = ({
  task,
  path,
}: {
  task: string
  path: string
}): boolean => titanIds().some(titanId => {
  const cards = Object.values(loadTitan({ titanId }).state.cards)

  return cards.some(card => card.id !== task && !taskDone({ card })
    && tempFolderName({ task: card.id }) === basename(path))
})

export function folderInUse({
  titanId,
  task,
  folder,
  programs,
}: {
  titanId: string
  task: string
  folder: TaskFolder
  programs: ProgramsInUse
}): string | undefined {
  const { path } = folder
  const taken = folder.temp ? anotherTaskUsesTemp({
    task,
    path,
  }) : anotherTaskUsesCopy({
    titanId,
    task,
    path,
  }) || linkedFromAnotherCopy({ folder })

  if (taken) {
    return 'another task uses its folder'
  }

  // KEEP: a server the task started keeps TMPDIR for all its later children.
  const namedAsTemp = folder.temp && programs.names({ path })
  const writtenShort = join(
    'runtime',
    'tasks',
    task,
  )

  if (namedAsTemp || programs.uses({ path }) || programs.uses({ path: writtenShort })) {
    return 'a running process uses its folder'
  }

  return undefined
}
