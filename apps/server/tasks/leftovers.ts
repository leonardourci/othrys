import { closeSync, existsSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { titanIds } from '#store/home-migration.ts'
import type { ProgramsInUse } from '#app/process-paths.ts'
import { loadTitan } from '#store/store.ts'
import { anotherTaskUsesCopy, copiesDir } from '#projects/copy-pool.ts'
import { git } from '#projects/git.ts'
import { FROM_COPY } from '#projects/model.ts'
import { canonical, othrysHome, taskRuntimeDir, within } from '#store/paths.ts'
import type { Card } from './model.ts'
import { quietRunner, type RunQuietly } from './run-quietly.ts'
import { taskDone } from './select.ts'
import { tempFolderName, tempFolderPath } from './temp-folder.ts'
import { hasSubmodules, readableCheckout, SUBMODULES_REASON, UNREADABLE_REASON } from './unsaved-work.ts'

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
const PACKAGE_FOLDERS = [
  PACKAGES,
  '.git',
]
const LINKING_FILES = [
  '*.md',
  '*.html',
  'task.json',
  'worker.log',
]
export const REMOVING = /\.[a-f0-9-]{36}\.removing$/
const KIB = 1024
export const PROGRAM_USES_IT = 'a running process uses its folder'
const NOT_PART_OF_PATH = /(?:[.,;:/]|:\d+)*(?:#.*)?$/
const OUTSIDE_GIT = 'fatal: not a git repository (or any'

type LeftoverKind = 'packages' | 'build' | 'cache' | 'python environment' | 'clone' | 'temp files' | 'cut-off cleanup' | 'copy' | 'files from its copy'

export interface Leftover {
  path: string
  kind: LeftoverKind
  bytes: number
  keep?: string
  save?: string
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

export const copyFolder = ({ path }: { path: string }): TaskFolder => sharedParentFolder({
  path,
  temp: false,
})

export function poolCopy({ card }: { card: Card }): TaskFolder | undefined {
  if (card.copy?.via !== 'worktree') {
    return undefined
  }

  const path = canonical({ path: card.copy.path }) ?? card.copy.path

  return dirname(path) === copiesDir() && isDirectory({ path }) ? copyFolder({ path }) : undefined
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
  const copy = card.copy?.state === 'flagged' ? poolCopy({ card }) : undefined

  if (copy) {
    folders.push(copy)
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
        ...PACKAGE_FOLDERS.map(name => `--exclude-dir=${name}`),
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

export const linksInto = ({
  folder,
  links,
}: {
  folder: TaskFolder
  links: string
}): string[] => links.split(folder.link).slice(1)
  .flatMap(rest => {
    const link = /^[^\s"'`<>()[\]]+/.exec(rest)?.[0].replace(
      NOT_PART_OF_PATH,
      '',
    )
    const outside = !link || link.split('/').some(part => part === '..' || part === '.git')

    return outside ? [] : [link]
  })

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

  return linksInto({
    folder,
    links,
  }).some(link => within({
    root: join(
      folder.path,
      link,
    ),
    path,
  }))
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
export const NOT_IGNORED_REASON = 'git does not ignore it'
export const NOT_A_BUILD_REASON = 'no git checkout says it is a build'
const BARE_REPOSITORY_REASON = 'it holds a git repository without a checkout'
// KEEP: Claude Code makes throwaway repositories here to show what a command changed; they never hold work.
const CLAUDE_DIFF_REPOSITORIES = '*/claude-*/bash-edit-diff'
const LINKED_REASON = 'a card or document links to it'
const HOLDS_RESULTS_REASON = 'it holds a checkout, log or screenshot'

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

export async function goesWithItsFolder({ path }: { path: string }): Promise<boolean> {
  return kindOf({ path }) !== undefined && !await holdsReleaseFiles({
    path,
    runQuietly: quietRunner(),
  })
}

const HOLDS_NOTHING_BUT_PACKAGES: LeftoverKind[] = [
  'packages',
  'python environment',
]

export function holdsOnlyPackages({ kind }: { kind: LeftoverKind }): boolean {
  return HOLDS_NOTHING_BUT_PACKAGES.includes(kind)
}

const saveDescription = ({ kind }: { kind: LeftoverKind }): string => holdsOnlyPackages({ kind })
  ? 'saves linked files and phone releases first'
  : 'saves linked files, logs, screenshots and phone releases first'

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
    return UNREADABLE_REASON
  }

  if (outsideGit && kind === 'build') {
    return NOT_A_BUILD_REASON
  }

  if (work.out) {
    return NOT_IGNORED_REASON
  }

  if (linked({
    folder,
    path,
    aroundToo: kind !== 'packages',
    links,
  })) {
    return LINKED_REASON
  }

  if (await holdsReleaseFiles({
    path,
    runQuietly,
  })) {
    return RELEASE_REASON
  }

  const {
    checkouts,
    bare,
  } = await checkoutsIn({
    path,
    runQuietly,
  })

  if (checkouts.length > 0 || bare) {
    return HOLDS_RESULTS_REASON
  }

  if (holdsOnlyPackages({ kind })) {
    return undefined
  }

  const result = await runQuietly({
    command: 'find',
    args: [
      path,
      '(',
      '-name',
      '*.log',
      '-o',
      '-iname',
      '*screenshot*',
      ')',
      '-print',
      '-quit',
    ],
  })

  return result ? HOLDS_RESULTS_REASON : undefined
}

async function disposableDecision({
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
}): Promise<{
  keep?: string
  save?: string
}> {
  const reason = await reasonToKeep({
    folder,
    path,
    kind,
    links,
    runQuietly,
  })

  if (reason === RELEASE_REASON || reason === LINKED_REASON || reason === HOLDS_RESULTS_REASON) {
    const nested = await checkoutsIn({
      path,
      runQuietly,
    })

    if (nested.bare) {
      return { keep: BARE_REPOSITORY_REASON }
    }

    for (const checkout of nested.checkouts) {
      const unreadable = await readableCheckout({ path: checkout })

      if (unreadable) {
        return { keep: unreadable }
      }
    }

    return { save: saveDescription({ kind }) }
  }

  if (reason === UNREADABLE_REASON && kind === 'packages') {
    const nested = await checkoutsIn({
      path,
      runQuietly,
    })

    if (nested.bare) {
      return { keep: BARE_REPOSITORY_REASON }
    }

    const named = linked({
      folder,
      path,
      aroundToo: false,
      links,
    })
    const release = await holdsReleaseFiles({
      path,
      runQuietly,
    })

    return named || release ? { save: saveDescription({ kind }) } : {}
  }

  return { keep: reason }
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

  const fromCopy = join(
    folder.path,
    FROM_COPY,
  )

  return [...new Set(paths)].filter(path => path !== folder.path && !within({
    root: fromCopy,
    path,
  }))
    .sort((
      left,
      right,
    ) => left.length - right.length)
}

export async function packagesIn({
  path,
  runQuietly,
}: {
  path: string
  runQuietly: RunQuietly
}): Promise<string[]> {
  const found = await runQuietly({
    command: 'find',
    args: [
      path,
      '-mindepth',
      '1',
      '-type',
      'd',
      '-name',
      PACKAGES,
      '-prune',
      '-print0',
    ],
  })

  return found.split('\0').filter(Boolean)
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
      '-mindepth',
      '1',
      '-path',
      CLAUDE_DIFF_REPOSITORIES,
      '-prune',
      '-o',
      '-name',
      '.git',
      '-prune',
      '-print0',
      '-o',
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

// KEEP: a folder can go while the list is made, and du then still prints the sizes of the others.
async function listedSizes({
  paths,
  runQuietly,
}: {
  paths: string[]
  runQuietly: RunQuietly
}): Promise<string> {
  try {
    return await runQuietly({
      command: 'du',
      args: [
        '-sk',
        ...paths,
      ],
    })
  } catch (error) {
    const {
      code,
      stdout,
    } = error as {
      code?: unknown
      stdout?: string
    }

    if (code === 1 && stdout) {
      return stdout
    }

    throw error
  }
}

async function sizes({
  items,
  runQuietly,
}: {
  items: Omit<Leftover, 'bytes'>[]
  runQuietly: RunQuietly
}): Promise<Leftover[]> {
  const sized = await bytesOf({
    paths: items.map(({ path }) => path),
    runQuietly,
  })

  const contains = ({
    parent,
    child,
  }: {
    parent: string
    child: string
  }) => parent !== child && within({
    root: parent,
    path: child,
  })
  const directChildren = ({ path }: { path: string }) => items.filter(child => contains({
    parent: path,
    child: child.path,
  }) && !items.some(parent => contains({
    parent: path,
    child: parent.path,
  }) && contains({
    parent: parent.path,
    child: child.path,
  })))

  return items.map(item => {
    const childrenBytes = directChildren({ path: item.path }).reduce(
      (
        sum,
        child,
      ) => sum + (sized.get(child.path) ?? 0),
      0,
    )

    return {
      ...item,
      bytes: Math.max(
        0,
        (sized.get(item.path) ?? 0) - childrenBytes,
      ),
    }
  }).sort((
    left,
    right,
  ) => right.path.length - left.path.length)
}

export async function bytesOf({
  paths,
  runQuietly,
}: {
  paths: string[]
  runQuietly: RunQuietly
}): Promise<Map<string, number>> {
  if (!paths.length) {
    return new Map()
  }

  const listed = await listedSizes({
    paths,
    runQuietly,
  })

  return new Map(listed.split('\n').filter(Boolean)
    .map(line => {
      const tab = line.indexOf('\t')

      return [
        line.slice(tab + 1),
        Number.parseInt(
          line,
          10,
        ) * KIB,
      ]
    }))
}

export const isCopy = ({ folder }: { folder: TaskFolder }) => dirname(folder.path) === copiesDir()

function copyReason({
  folder,
  found,
  items,
}: {
  folder: TaskFolder
  found: string[]
  items: Omit<Leftover, 'bytes'>[]
}): string | undefined {
  const goesBefore = ({ path }: { path: string }) => items.some(({
    path: root,
    keep,
  }) => keep === undefined && (root === path || within({
    root,
    path,
  })))
  const checkout = found.find(path => existsSync(join(
    path,
    '.git',
  )) && !goesBefore({ path }))

  if (checkout) {
    return `${relative(
      folder.path,
      checkout,
    )} is another checkout`
  }

  return hasSubmodules({ path: folder.path }) ? SUBMODULES_REASON : undefined
}

function savedByEarlierCleanup({
  path,
  keptRoot,
}: {
  path: string
  keptRoot: string
}): boolean {
  if (!lstatSync(
    path,
    { throwIfNoEntry: false },
  )?.isSymbolicLink()) {
    return false
  }

  try {
    return within({
      root: realpathSync(keptRoot),
      path: realpathSync(path),
    })
  } catch {
    return false
  }
}

export async function leftoversIn({
  folder,
  links,
  runQuietly,
  keptRoot,
}: {
  folder: TaskFolder
  links: string
  runQuietly: RunQuietly
  keptRoot: string
}): Promise<Leftover[]> {
  const items: Omit<Leftover, 'bytes'>[] = []

  const tempReason = async ({
    checkouts,
    bare,
  }: {
    checkouts: string[]
    bare: boolean
  }) => {
    if (bare) {
      return BARE_REPOSITORY_REASON
    }

    for (const checkout of checkouts) {
      const reason = await readableCheckout({ path: checkout })

      if (reason) {
        return `${relative(
          folder.path,
          checkout,
        )}: ${reason}`
      }
    }

    return undefined
  }

  if (folder.temp) {
    const rootCheckout = lstatSync(
      join(
        folder.path,
        '.git',
      ),
      { throwIfNoEntry: false },
    ) !== undefined
    const rootBare = existsSync(join(
      folder.path,
      'HEAD',
    )) && existsSync(join(
      folder.path,
      'objects',
    ))

    if (rootCheckout || rootBare) {
      const nested = await leftoversIn({
        folder: {
          ...folder,
          temp: false,
        },
        links,
        runQuietly,
        keptRoot,
      })

      return sizes({
        items: [
          ...nested,
          {
            path: folder.path,
            kind: 'temp files',
            checkouts: [],
            keep: 'its temporary folder root is a Git repository; unique work stays here',
          },
        ],
        runQuietly,
      })
    }

    for (const name of readdirSync(folder.path)) {
      const path = join(
        folder.path,
        name,
      )

      if (savedByEarlierCleanup({
        path,
        keptRoot,
      })) {
        continue
      }

      const {
        checkouts,
        bare,
      } = await checkoutsIn({
        path,
        runQuietly,
      })
      const holdsResults = checkouts.length > 0 || linked({
        folder,
        path,
        aroundToo: false,
        links,
      }) || await holdsReleaseFiles({
        path,
        runQuietly,
      })
      items.push({
        path,
        kind: 'temp files',
        checkouts,
        keep: await tempReason({
          checkouts,
          bare,
        }),
        save: holdsResults ? 'saves its files and work first' : undefined,
      })
    }

    const nested = await leftoversIn({
      folder: {
        ...folder,
        temp: false,
      },
      links,
      runQuietly,
      keptRoot,
    })

    const decidedBelow = ({ path }: { path: string }) => nested.some(child => {
      const checkoutOrCutOff = child.kind === 'clone' || child.kind === 'cut-off cleanup'

      return child.path === path && checkoutOrCutOff
    })
    const sharesTempEntry = ({ path }: { path: string }) => items.some(item => item.path === path)

    const nestedToKeep = nested.filter(child => decidedBelow({ path: child.path })
      || !sharesTempEntry({ path: child.path }))
    const tempEntriesToKeep = items.filter(item => !decidedBelow({ path: item.path }))

    return sizes({
      items: [
        ...nestedToKeep,
        ...tempEntriesToKeep,
      ],
      runQuietly,
    })
  }

  const found = await candidates({
    folder,
    runQuietly,
  })

  for (const path of [...found]) {
    if (kindOf({ path }) === 'packages') {
      const nested = await checkoutsIn({
        path,
        runQuietly,
      })

      for (const checkout of nested.checkouts) {
        if (!found.includes(checkout)) {
          found.push(checkout)
        }
      }
    }
  }

  for (const path of found) {
    if (REMOVING.test(path)) {
      items.push({
        path,
        kind: 'cut-off cleanup',
        checkouts: [],
      })
      continue
    }

    const checkout = lstatSync(
      join(
        path,
        '.git',
      ),
      { throwIfNoEntry: false },
    ) !== undefined
    const kind = checkout ? undefined : kindOf({ path })

    if (kind) {
      items.push({
        path,
        kind,
        checkouts: [],
        ...await disposableDecision({
          folder,
          path,
          kind,
          links,
          runQuietly,
        }),
      })
    } else if (checkout) {
      items.push({
        path,
        kind: 'clone',
        checkouts: [path],
        save: 'saves its files and work first',
        keep: await readableCheckout({ path }),
      })
    }
  }

  const fromCopy = join(
    folder.path,
    FROM_COPY,
  )

  if (isDirectory({ path: fromCopy })) {
    items.push({
      path: fromCopy,
      kind: 'files from its copy',
      checkouts: [],
      keep: 'git ignored these files in its copy, so they may exist only here',
    })
  }

  if (!isCopy({ folder })) {
    return sizes({
      items,
      runQuietly,
    })
  }

  return sizes({
    items: [
      ...items,
      {
        path: folder.path,
        kind: 'copy',
        checkouts: [],
        keep: copyReason({
          folder,
          found,
          items,
        }),
      },
    ],
    runQuietly,
  })
}

const linkedFromAnotherCopy = ({ folder }: { folder: TaskFolder }): boolean => {
  const copies = copiesDir()

  if (!isCopy({ folder })) {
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
    return PROGRAM_USES_IT
  }

  return undefined
}
