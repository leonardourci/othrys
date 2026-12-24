import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, rename } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { processPaths } from '#core/process-paths.ts'
import { anotherTaskUsesCopy } from '#projects/copy-pool.ts'
import { git } from '#projects/git.ts'
import { othrysHome, within } from '#store/paths.ts'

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
const REMOVING = /\.[a-f0-9-]{36}\.removing$/
const KIB = 1024
const OUTSIDE_GIT = 'fatal: not a git repository (or any'

export type RunQuietly = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => Promise<string>

interface Cleaned {
  count: number
  bytes: number
  kept: string[]
}

async function removableFolders({
  root,
  runQuietly,
}: {
  root: string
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
      root,
      '-name',
      '.git',
      '-prune',
      '-o',
      '-type',
      'd',
      '(',
      '-name',
      PACKAGES,
      '-prune',
      '-print0',
      '-o',
      '(',
      ...builds,
      ')',
      '-print0',
      ')',
    ],
  })

  return found.split('\0').filter(Boolean)
}

async function linesLinkingTo({
  task,
  runQuietly,
}: {
  task: string
  runQuietly: RunQuietly
}): Promise<string> {
  const folders = LINKING_FOLDERS.map(name => join(
    othrysHome(),
    name,
  )).filter(existsSync)

  try {
    return await runQuietly({
      command: 'grep',
      args: [
        '-rhF',
        ...LINKING_FILES.map(name => `--include=${name}`),
        '-e',
        `/${task}/`,
        ...folders,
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

function linked({
  root,
  path,
  task,
  lines,
}: {
  root: string
  path: string
  task: string
  lines: string
}): boolean {
  const linksInside = lines.includes(`/${task}/${relative(
    root,
    path,
  )}`)

  if (linksInside || basename(path) === PACKAGES) {
    return linksInside
  }

  const links = lines.matchAll(new RegExp(
    `/${task}/([^\\s"'\`<>()\\[\\]]+)`,
    'g',
  ))

  return [...links].some(([
    , link,
  ]) => within({
    root: join(
      root,
      link.replace(
        /[.,;:]+$/,
        '',
      ),
    ),
    path,
  }))
}

async function reasonToKeep({
  root,
  path,
  task,
  lines,
  runQuietly,
}: {
  root: string
  path: string
  task: string
  lines: string
  runQuietly: RunQuietly
}): Promise<string | undefined> {
  const packages = basename(path) === PACKAGES
  // Lists tracked files and new files git does not ignore, so an empty list means nothing in the folder is work.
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
    // A repository around the Othrys home says nothing about the task's own files.
    env: { GIT_CEILING_DIRECTORIES: dirname(root) },
  })
  const outsideGit = !work.ok && work.err.startsWith(OUTSIDE_GIT)

  if (!work.ok && !outsideGit) {
    return 'git cannot read its checkout'
  }

  if (outsideGit && !packages) {
    return 'no git checkout says it is a build'
  }

  if (work.out) {
    return 'git does not ignore it'
  }

  if (linked({
    root,
    path,
    task,
    lines,
  })) {
    return 'a card or document links to it'
  }

  const resultFiles = packages ? [] : [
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

const removeFolder = ({
  path,
  runQuietly,
}: {
  path: string
  runQuietly: RunQuietly
}) => runQuietly({
  command: 'rm',
  args: [
    '-rf',
    path,
  ],
})

async function finishCutOffRemovals({
  root,
  runQuietly,
  names,
  due,
}: {
  root: string
  runQuietly: RunQuietly
  names: string[]
  due(): boolean
}): Promise<boolean> {
  for (const name of names) {
    if (REMOVING.test(name)) {
      if (!due()) {
        return false
      }

      await removeFolder({
        path: join(
          root,
          name,
        ),
        runQuietly,
      })
    }
  }

  return true
}

export async function cleanFolder({
  titanId,
  task,
  root,
  due,
  runQuietly,
}: {
  titanId: string
  task: string
  root: string
  due(): boolean
  runQuietly: RunQuietly
}): Promise<Cleaned | { skipped: string }> {
  const kept: string[] = []
  const removed: string[] = []
  let bytes = 0
  const names = await readdir(root)
  const folders = await removableFolders({
    root,
    runQuietly,
  })

  if (!folders.length && !names.some(name => REMOVING.test(name))) {
    return {
      count: 0,
      bytes,
      kept,
    }
  }

  if (anotherTaskUsesCopy({
    titanId,
    task,
    path: root,
  })) {
    return { skipped: 'another task uses its folder' }
  }

  const runtimeFolder = join(
    'runtime',
    'tasks',
    task,
  )

  if ((await processPaths()).some(path => path.includes(runtimeFolder) || path.includes(root))) {
    return { skipped: 'a running process uses its folder' }
  }

  const finishedRemovals = await finishCutOffRemovals({
    root,
    runQuietly,
    names,
    due,
  })

  if (!finishedRemovals) {
    return { skipped: 'the task is active again' }
  }

  const lines = await linesLinkingTo({
    task,
    runQuietly,
  })

  for (const path of folders) {
    const alreadyRemoved = removed.some(root => within({
      root,
      path,
    }))

    if (alreadyRemoved) {
      continue
    }

    const reason = await reasonToKeep({
      root,
      path,
      task,
      lines,
      runQuietly,
    })

    if (reason) {
      kept.push(`${relative(
        root,
        path,
      )}: ${reason}`)
      continue
    }

    const size = await runQuietly({
      command: 'du',
      args: [
        '-sk',
        path,
      ],
    })

    if (!due()) {
      return { skipped: 'the task is active again' }
    }

    // A stop can cut the deletion off, and a half-deleted folder would look installed to a reopened task.
    const removing = join(
      root,
      `${basename(path)}.${randomUUID()}.removing`,
    )
    await rename(
      path,
      removing,
    )
    await removeFolder({
      path: removing,
      runQuietly,
    })
    removed.push(path)
    bytes += Number.parseInt(
      size,
      10,
    ) * KIB
  }

  return {
    count: removed.length,
    bytes,
    kept,
  }
}
