import { randomUUID } from 'node:crypto'
import { constants, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { cp, readdir, lstat, mkdir, readlink, stat, open } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { checkSavedWork, saveDiscardedWork, savedWorkText } from '#projects/copy-discard.ts'
import { takeOutFiles, tooBigForGit } from '#projects/copy-files.ts'
import { commonDir, git } from '#projects/git.ts'
import { readableCheckout } from './unsaved-work.ts'
import { FROM_COPY, type TaskCopy } from '#projects/model.ts'
import { TitanError } from '#store/errors.ts'
import { canonical, taskRuntimeDir, within } from '#store/paths.ts'
import { replaceFile, syncDirectory } from '#store/storage.ts'
import type { RunQuietly } from './run-quietly.ts'
import { linksInto, type Leftover, type TaskFolder } from './leftovers.ts'

interface KeptLink {
  path: string
  target: string
}

async function copyKeptEntry({
  from,
  to,
  links,
  keptRoot,
}: {
  keptRoot: string
  from: string
  to: string
  links: KeptLink[]
}): Promise<void> {
  const entry = await lstat(from)
  await mkdir(
    dirname(to),
    {
      recursive: true,
      mode: 0o700,
    },
  )

  if (entry.isDirectory()) {
    await mkdir(
      to,
      {
        recursive: true,
        mode: 0o700,
      },
    )

    for (const name of await readdir(from)) {
      await copyKeptEntry({
        from: join(
          from,
          name,
        ),
        to: join(
          to,
          name,
        ),
        links,
        keptRoot,
      })
    }

    return
  }

  if (entry.isSymbolicLink()) {
    const target = await stat(from).catch(() => undefined)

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
        message: `the symbolic link ${from} does not lead to a regular file; its folder was kept`,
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

async function flushKept({ path }: { path: string }): Promise<void> {
  const entry = lstatSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!entry || entry.isSymbolicLink()) {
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
    taskRuntimeDir({ task }),
    FROM_COPY,
    folder.temp ? 'temp' : 'runtime',
    relative(
      folder.path,
      path,
    ),
  )
  let free = target
  let version = 1

  while (lstatSync(
    free,
    { throwIfNoEntry: false },
  )) {
    version++
    free = `${target}.${version}`
  }

  return free
}

export async function saveLeftover({
  task,
  folder,
  leftover,
  path,
  links,
  to,
  runQuietly,
}: {
  runQuietly: RunQuietly
  to: string
  task: string
  folder: TaskFolder
  leftover: Leftover
  path: string
  links: string
}): Promise<void> {
  const keptLinks: KeptLink[] = []
  const copyEntry = ({
    from,
    to,
  }: {
    from: string
    to: string
  }) => copyKeptEntry({
    from,
    to,
    links: keptLinks,
    keptRoot: join(
      taskRuntimeDir({ task }),
      FROM_COPY,
    ),
  })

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
      {
        recursive: true,
        mode: 0o700,
      },
    )
    replaceFile({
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

    const clone = lstatSync(join(
      path,
      '.git',
    )).isDirectory()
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
      {
        recursive: true,
        mode: 0o700,
      },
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
        message: 'git cannot read its checkout',
      })
    }

    const checkpoint = join(
      taskRuntimeDir({ task }),
      'cleanup-git-started',
    )
    writeFileSync(
      checkpoint,
      '',
    )

    try {
      if (clone) {
        await cp(
          join(
            path,
            '.git',
          ),
          join(
            to,
            '.git',
          ),
          {
            recursive: true,
            preserveTimestamps: true,
            verbatimSymlinks: true,
            mode: constants.COPYFILE_FICLONE,
          },
        )
      }

      const project = clone ? to : common!
      const checked = await checkSavedWork({
        path,
        task,
        project,
        saved,
      })
      const readable = await git({
        cwd: project,
        args: [
          'fsck',
          '--full',
        ],
      })

      if (checked || !readable.ok) {
        throw new TitanError({
          code: 'COPY_FAILED',
          message: checked ?? 'its saved Git objects could not be read back',
        })
      }

      replaceFile({
        path: join(
          to,
          'saved-work.md',
        ),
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
      const changedGit = await runQuietly({
        command: 'find',
        args: [
          gitDirectory.out,
          '(',
          '-newer',
          checkpoint,
          '-o',
          '-cnewer',
          checkpoint,
          ')',
          '-print',
          '-quit',
        ],
      })

      if (latest || changedGit) {
        throw new TitanError({
          code: 'COPY_FAILED',
          message: latest ?? 'its Git data changed while its work was saved',
        })
      }
    } finally {
      rmSync(
        checkpoint,
        { force: true },
      )
    }

    return
  }

  const linkedResultNames = new Set(linksInto({
    folder,
    links,
  }).filter(name => within({
    root: leftover.path,
    path: join(
      folder.path,
      name,
    ),
  }) || join(
    folder.path,
    name,
  ) === leftover.path || within({
    root: join(
      folder.path,
      name,
    ),
    path: leftover.path,
  }))
    .map(name => within({
      root: join(
        folder.path,
        name,
      ),
      path: leftover.path,
    }) ? '' : relative(
        leftover.path,
        join(
          folder.path,
          name,
        ),
      )))

  if (leftover.kind === 'temp files') {
    await copyEntry({
      from: path,
      to,
    })
    await finish()

    return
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

    const result = /\.(?:aab|ipa|log)$/i.test(from) || basename(from) === 'mapping.txt' || /screenshot/i.test(inside)
    const linked = [...linkedResultNames].some(name => (!name && leftover.kind !== 'packages') || (Boolean(name) && (inside === name || inside.startsWith(`${name}/`))))

    if (result || linked) {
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
