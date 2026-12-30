import { randomUUID } from 'node:crypto'
import { constants, lstatSync, mkdirSync, type Stats } from 'node:fs'
import { cp, readdir, lstat, mkdir, readlink, stat, open, rm, readFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { checkSavedWork, saveDiscardedWork, savedWorkText } from '#projects/copy-discard.ts'
import { takeOutFiles, tooBigForGit } from '#projects/copy-files.ts'
import { commonDir, git } from '#projects/git.ts'
import { FROM_COPY, type TaskCopy } from '#projects/model.ts'
import { TitanError } from '#store/errors.ts'
import { canonical, taskRuntimeDir, within } from '#store/paths.ts'
import { replaceFile, syncDirectory } from '#store/storage.ts'
import { holdsOnlyPackages, isClone, linksInto, type Leftover, type TaskFolder } from './leftovers.ts'
import { readableCheckout, UNREADABLE_REASON } from './unsaved-work.ts'

const COMPARE_BYTES = 64 * 1024
const PRIVATE = {
  recursive: true,
  mode: 0o700,
}

export interface SaveAttempt {
  copied: {
    from: string
    to: string
  }[]
  written: {
    path: string
    text: string
  }[]
  links: KeptLink[]
}

interface KeptLink {
  path: string
  target: string
}

// KEEP: only these file system failures keep one folder; any other error is a defect and still stops the task's cleanup.
const FILE_FAILURES = [
  'EACCES',
  'EPERM',
  'ENOENT',
  'EIO',
]

const fileFailure = ({ error }: { error: unknown }): NodeJS.ErrnoException | undefined => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined

  return typeof code === 'string' && FILE_FAILURES.includes(code) ? error as NodeJS.ErrnoException : undefined
}

export const isFileFailure = ({ error }: { error: unknown }): boolean => fileFailure({ error }) !== undefined

// The folder is moved aside while it is saved, so a path in the failure is named by the folder's original place.
export function savedFolderFailure({
  error,
  checking,
  original,
}: {
  error: unknown
  checking: string
  original: string
}): unknown {
  const failure = fileFailure({ error })

  if (!failure) {
    return error
  }

  const path = failure.path ?? checking
  const named = within({
    root: checking,
    path,
  }) ? join(
      original,
      relative(
        checking,
        path,
      ),
    ) : path

  return new TitanError({
    code: 'COPY_FAILED',
    message: `${named} could not be read or saved (${failure.code}); its folder was kept`,
    cause: error,
  })
}

// KEEP: a socket or FIFO holds no data, and copying it fails while opening a FIFO blocks; devices stay refused.
const transientEntry = ({ entry }: { entry: Stats }): boolean => entry.isSocket() || entry.isFIFO()

async function dataNames({ path }: { path: string }): Promise<string[]> {
  const names: string[] = []

  for (const name of await readdir(path)) {
    const entry = await lstat(join(
      path,
      name,
    ))

    if (!transientEntry({ entry })) {
      names.push(name)
    }
  }

  return names.sort()
}

async function copyKeptEntry({
  from,
  to,
  links,
  keptRoot,
  skipFolders,
}: {
  skipFolders?: string[]
  keptRoot: string
  from: string
  to: string
  links: KeptLink[]
}): Promise<void> {
  const entry = await lstat(from)

  if (transientEntry({ entry })) {
    return
  }

  await mkdir(
    dirname(to),
    PRIVATE,
  )

  if (entry.isDirectory()) {
    await mkdir(
      to,
      PRIVATE,
    )

    for (const name of await readdir(from)) {
      const child = join(
        from,
        name,
      )

      if (skipFolders?.includes(name) && (await lstat(child)).isDirectory()) {
        continue
      }

      await copyKeptEntry({
        from: child,
        to: join(
          to,
          name,
        ),
        links,
        keptRoot,
        skipFolders,
      })
    }

    return
  }

  if (entry.isSymbolicLink()) {
    const target = await stat(from).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }

      throw error
    })

    const destination = canonical({ path: from })

    if (target?.isDirectory() && destination && within({
      root: keptRoot,
      path: destination,
    })) {
      await cp(
        from,
        to,
        { verbatimSymlinks: true },
      )

      return
    }

    if (!target?.isFile()) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: `a symbolic link does not lead to a regular file; its folder was kept (${basename(from)})`,
      })
    }

    links.push({
      path: to,
      target: await readlink(from),
    })
  }

  await cp(
    from,
    to,
    {
      dereference: entry.isSymbolicLink(),
      preserveTimestamps: true,
      mode: constants.COPYFILE_FICLONE,
    },
  )
}

// KEEP: Git refreshes object timestamps during readback, so metadata checks compare contents.
async function sameKeptEntry({
  from,
  to,
  subset = false,
  links,
}: {
  from: string
  to: string
  subset?: boolean
  links?: KeptLink[]
}): Promise<boolean> {
  const linkSource = await lstat(from)
  const saved = await lstat(to)
  const copiedLink = links?.find(link => link.path === to)
  const isCopiedLink = linkSource.isSymbolicLink() && saved.isFile() && copiedLink !== undefined
  const followsCopiedLink = isCopiedLink && await readlink(from) === copiedLink.target
  const source = followsCopiedLink ? await stat(from) : linkSource

  if ((!subset || !source.isDirectory()) && (source.mode & 0o777) !== (saved.mode & 0o777)) {
    return false
  }

  if (source.isSymbolicLink()) {
    return saved.isSymbolicLink() && await readlink(from) === await readlink(to)
  }

  if (source.isDirectory()) {
    if (!saved.isDirectory()) {
      return false
    }

    const names = await dataNames({ path: from })
    const keptNames = (await readdir(to)).sort()

    const missingEntry = keptNames.some(name => !names.includes(name))

    if ((!subset && names.length !== keptNames.length) || missingEntry) {
      return false
    }

    for (const name of keptNames) {
      if (!await sameKeptEntry({
        from: join(
          from,
          name,
        ),
        to: join(
          to,
          name,
        ),
        subset,
        links,
      })) {
        return false
      }
    }

    return true
  }

  if (!source.isFile() || !saved.isFile() || source.size !== saved.size) {
    return false
  }

  const left = await open(
    from,
    'r',
  )

  try {
    const right = await open(
      to,
      'r',
    )

    try {
      const sourceBytes = Buffer.alloc(COMPARE_BYTES)
      const savedBytes = Buffer.alloc(COMPARE_BYTES)

      for (let position = 0; position < source.size; position += COMPARE_BYTES) {
        const length = Math.min(
          COMPARE_BYTES,
          source.size - position,
        )
        const [
          readSource,
          readSaved,
        ] = await Promise.all([
          left.read(
            sourceBytes,
            0,
            length,
            position,
          ),
          right.read(
            savedBytes,
            0,
            length,
            position,
          ),
        ])

        const complete = readSource.bytesRead === length && readSaved.bytesRead === length
        const identical = sourceBytes.subarray(
          0,
          length,
        ).equals(savedBytes.subarray(
          0,
          length,
        ))

        if (!complete || !identical) {
          return false
        }
      }

      const current = followsCopiedLink ? await stat(from) : await lstat(from)

      const sameFile = current.ino === source.ino && current.size === source.size
      const untouched = current.mtimeMs === source.mtimeMs && current.ctimeMs === source.ctimeMs
      const sameLink = !followsCopiedLink || await readlink(from) === copiedLink?.target

      return sameFile && untouched && sameLink
    } finally {
      await right.close()
    }
  } finally {
    await left.close()
  }
}

async function flushKept({ path }: { path: string }): Promise<void> {
  const entry = lstatSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!entry || entry.isSymbolicLink() || transientEntry({ entry })) {
    return
  }

  if (entry.isDirectory()) {
    for (const name of await readdir(path)) {
      await flushKept({
        path: join(
          path,
          name,
        ),
      })
    }

    syncDirectory({ dir: path })

    return
  }

  const file = await open(
    path,
    'r',
  )

  try {
    await file.sync()
  } finally {
    await file.close()
  }
}

export const keptFilesRoot = ({ task }: { task: string }): string => join(
  taskRuntimeDir({ task }),
  FROM_COPY,
)

export const keptFolder = ({
  task,
  folder,
}: {
  task: string
  folder: TaskFolder
}): string => join(
  keptFilesRoot({ task }),
  folder.temp ? 'temp' : 'runtime',
)

export function keptLeftover({
  task,
  folder,
  path,
}: {
  task: string
  folder: TaskFolder
  path: string
}): string {
  const target = join(
    keptFolder({
      task,
      folder,
    }),
    relative(
      folder.path,
      path,
    ),
  )

  return freeKeptPath({ path: target })
}

function freeKeptPath({ path }: { path: string }): string {
  let free = path
  let version = 1

  while (lstatSync(
    free,
    { throwIfNoEntry: false },
  )) {
    version++
    free = `${path}.${version}`
  }

  return free
}

export async function discardRedundantSave({
  to,
  checking,
  original,
  attempt,
}: {
  to: string
  checking: string
  original: string
  attempt: SaveAttempt
}): Promise<void> {
  const sourceRoot = lstatSync(
    checking,
    { throwIfNoEntry: false },
  ) ? checking : original

  const recorded = ({ path }: { path: string }) => {
    const written = attempt.written.some(file => file.path === path)
    const copied = attempt.copied.some(copy => within({
      root: copy.to,
      path,
    }))

    return written || copied
  }

  const knownFiles = async ({ path }: { path: string }): Promise<boolean> => {
    const entry = lstatSync(
      path,
      { throwIfNoEntry: false },
    )

    if (!entry) {
      return true
    }

    if (!entry.isDirectory()) {
      return recorded({ path })
    }

    const names = await readdir(path)

    if (!names.length && path !== to && !recorded({ path })) {
      return false
    }

    for (const name of names) {
      if (!await knownFiles({
        path: join(
          path,
          name,
        ),
      })) {
        return false
      }
    }

    return true
  }

  if (!await knownFiles({ path: to })) {
    return
  }

  try {
    for (const copy of attempt.copied) {
      if (!lstatSync(
        copy.to,
        { throwIfNoEntry: false },
      )) {
        continue
      }

      const from = within({
        root: checking,
        path: copy.from,
      }) ? join(
          sourceRoot,
          relative(
            checking,
            copy.from,
          ),
        ) : copy.from

      if (!await sameKeptEntry({
        from,
        to: copy.to,
        subset: true,
        links: attempt.links,
      })) {
        return
      }
    }

    for (const file of attempt.written) {
      const entry = lstatSync(
        file.path,
        { throwIfNoEntry: false },
      )

      if (entry) {
        if (!entry.isFile()) {
          return
        }

        const text = await readFile(
          file.path,
          'utf8',
        )

        if (text !== file.text) {
          return
        }
      }
    }
  } catch (error) {
    if ([
      'ENOENT',
      'ENOTDIR',
    ].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return
    }

    throw error
  }

  await rm(
    to,
    {
      recursive: true,
      force: true,
    },
  )

  for (const copy of attempt.copied.filter(copy => !within({
    root: to,
    path: copy.to,
  }))) {
    await rm(
      copy.to,
      {
        recursive: true,
        force: true,
      },
    )
  }

  for (const file of attempt.written.filter(file => !within({
    root: to,
    path: file.path,
  }))) {
    await rm(
      file.path,
      { force: true },
    )
  }
}

async function keepWorktreeHistory({
  path,
  task,
}: {
  path: string
  task: string
}): Promise<void> {
  const reflog = await git({
    cwd: path,
    args: [
      'reflog',
      'show',
      '--format=%H',
      'HEAD',
    ],
  })

  if (!reflog.ok) {
    throw new TitanError({
      code: 'COPY_FAILED',
      message: 'git cannot read its worktree history',
    })
  }

  for (const commit of new Set(reflog.out.split('\n').filter(Boolean))) {
    const kept = await git({
      cwd: path,
      args: [
        '-c',
        'core.fsync=all',
        'update-ref',
        '--no-deref',
        `refs/othrys/kept-worktrees/${task}/${commit}`,
        commit,
      ],
    })

    if (!kept.ok) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: 'git could not keep its worktree history',
      })
    }
  }
}

export async function saveLeftover({
  task,
  folder,
  leftover,
  path,
  links,
  to,
  attempt,
}: {
  attempt: SaveAttempt
  to: string
  task: string
  folder: TaskFolder
  leftover: Leftover
  path: string
  links: string
}): Promise<void> {
  const keptLinks = attempt.links
  const runtimeFolder = taskRuntimeDir({ task })
  const keptRoot = join(
    canonical({ path: runtimeFolder }) ?? runtimeFolder,
    FROM_COPY,
  )

  const copyEntry = ({
    from,
    to,
    skipFolders,
  }: {
    from: string
    to: string
    skipFolders?: string[]
  }) => {
    attempt.copied.push({
      from,
      to,
    })

    return copyKeptEntry({
      from,
      to,
      links: keptLinks,
      keptRoot,
      skipFolders,
    })
  }

  const writeKept = ({
    path,
    text,
  }: {
    path: string
    text: string
  }) => {
    attempt.written.push({
      path,
      text,
    })
    replaceFile({
      path,
      text,
    })
  }

  const saveLinks = () => {
    if (!keptLinks.length) {
      return
    }

    const directory = join(
      taskRuntimeDir({ task }),
      'cleanup-links',
    )
    mkdirSync(
      directory,
      PRIVATE,
    )
    writeKept({
      path: join(
        directory,
        `${randomUUID()}.json`,
      ),
      text: JSON.stringify(keptLinks),
    })
  }

  const finish = async () => {
    saveLinks()
    await flushKept({ path: to })

    for (const file of attempt.written) {
      await flushKept({ path: file.path })
    }

    for (const copy of attempt.copied.filter(copy => !within({
      root: to,
      path: copy.to,
    }))) {
      await flushKept({ path: copy.to })
    }

    if (!lstatSync(
      to,
      { throwIfNoEntry: false },
    )) {
      return
    }

    const root = taskRuntimeDir({ task })

    for (let parent = dirname(to); within({
      root,
      path: parent,
    }); parent = dirname(parent)) {
      syncDirectory({ dir: parent })
    }
  }

  if (leftover.kind === 'clone') {
    const reason = await readableCheckout({ path })

    if (reason) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: reason,
      })
    }

    const clone = isClone({ path })
    const common = await commonDir({ cwd: path })
    const copy: TaskCopy = {
      path: leftover.path,
      project: to,
      via: 'command',
      state: 'flagged',
    }
    const leftOut = await tooBigForGit({ path })
    const saved = await saveDiscardedWork({
      task,
      copy: {
        ...copy,
        path,
      },
      at: new Date().toISOString(),
      leftOut,
    })

    mkdirSync(
      to,
      PRIVATE,
    )

    const gitDirectory = await git({
      cwd: path,
      args: [
        'rev-parse',
        '--absolute-git-dir',
      ],
    })

    if (!gitDirectory.ok) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: UNREADABLE_REASON,
      })
    }

    if (!clone) {
      await keepWorktreeHistory({
        path,
        task,
      })
    }

    const metadata = clone ? join(
      to,
      '.git',
    ) : freeKeptPath({ path: `${to}.worktree-git` })
    attempt.copied.push({
      from: gitDirectory.out,
      to: metadata,
    })
    await cp(
      gitDirectory.out,
      metadata,
      {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        // eslint-disable-next-line othrys/object-params -- Node owns the filter signature.
        filter: async source => !transientEntry({ entry: await lstat(source) }),
      },
    )
    const project = clone ? to : common
    const checked = await checkSavedWork({
      path,
      task,
      project,
      saved,
    })
    const copiedGitReadable = clone ? await git({
      cwd: project,
      args: [
        'fsck',
        '--full',
      ],
    }) : { ok: true }

    if (checked || !copiedGitReadable.ok) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: checked ?? 'its saved Git objects could not be read back',
      })
    }

    writeKept({
      path: freeKeptPath({ path: `${to}.restore.md` }),
      text: `${savedWorkText({
        ref: saved.ref!,
        task,
        project: basename(project) === '.git' ? dirname(project) : project,
      })}\n`,
    })
    await takeOutFiles({
      path,
      inside: '',
      copy,
      task,
      links,
      builds: false,
      tooBig: leftOut,
      to,
      linkFolder: folder,
      leaveLink: false,
      copyEntry,
    })

    await finish()

    const latest = await checkSavedWork({
      path,
      task,
      project,
      saved,
    })
    const unchangedGit = await sameKeptEntry({
      from: gitDirectory.out,
      to: metadata,
    })

    if (latest || !unchangedGit) {
      throw new TitanError({
        code: 'COPY_FAILED',
        message: latest ?? 'its Git data changed while its work was saved',
      })
    }

    return
  }

  if (leftover.kind === 'temp files') {
    await copyEntry({
      from: path,
      to,
    })
    await finish()

    return
  }

  const onlyPackages = holdsOnlyPackages({ kind: leftover.kind })
  const linkedPaths = linksInto({
    folder,
    links,
  }).map(name => join(
    folder.path,
    name,
  ))
  const wholeFolderLinked = !onlyPackages && linkedPaths.some(linkedPath => within({
    root: linkedPath,
    path: leftover.path,
  }))
  const linkedInside = linkedPaths.filter(linkedPath => linkedPath !== leftover.path && within({
    root: leftover.path,
    path: linkedPath,
  })).map(linkedPath => relative(
    leftover.path,
    linkedPath,
  ))

  for (const name of linkedInside) {
    await copyEntry({
      from: join(
        path,
        name,
      ),
      to: join(
        to,
        name,
      ),
    })
  }

  const visit = async ({
    from,
    inside,
  }: {
    from: string
    inside: string
  }): Promise<void> => {
    const entry = lstatSync(from)

    if (entry.isDirectory()) {
      for (const name of await readdir(from)) {
        await visit({
          from: join(
            from,
            name,
          ),
          inside: join(
            inside,
            name,
          ),
        })
      }

      return
    }

    const release = /\.(?:aab|ipa)$/i.test(from) || basename(from) === 'mapping.txt'
    const namedResult = !onlyPackages && (/\.log$/i.test(from) || /screenshot/i.test(inside))
    const result = release || namedResult
    const alreadyCopied = linkedInside.some(name => inside === name || inside.startsWith(`${name}/`))

    if (!alreadyCopied && (result || wholeFolderLinked)) {
      await copyEntry({
        from,
        to: join(
          to,
          inside,
        ),
      })
    }
  }

  await visit({
    from: path,
    inside: '',
  })
  await finish()
}
