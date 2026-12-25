import { constants, existsSync, lstatSync, readdirSync, symlinkSync } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, readlink, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { copyFolder, goesWithItsFolder, linksInto, linksTo } from '#tasks/leftovers.ts'
import { quietRunner } from '#tasks/run-quietly.ts'
import { changesIn } from '#tasks/unsaved-work.ts'
import { FROM_COPY, type TaskCopy } from './model.ts'

const PRIVATE = {
  recursive: true,
  mode: 0o700,
}
const COMPARED_BYTES = 16 * 1024 * 1024
const LEFT_OUT = new Set([
  '.git',
  'node_modules',
])

const fromCopyFolder = ({ task }: { task: string }) => join(
  taskRuntimeDir({ task }),
  FROM_COPY,
)

const entryAt = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
)

const reaches = ({
  entry,
  link,
}: {
  entry: string
  link: string
}) => link === entry || link.startsWith(`${entry}/`)

async function identical({
  left,
  right,
}: {
  left: string
  right: string
}): Promise<boolean> {
  const one = entryAt({ path: left })
  const other = entryAt({ path: right })

  if (one?.isSymbolicLink() && other?.isSymbolicLink()) {
    return await readlink(left) === await readlink(right)
  }

  if (!one?.isFile() || !other?.isFile() || one.size !== other.size || one.size > COMPARED_BYTES) {
    return false
  }

  return (await readFile(left)).equals(await readFile(right))
}

function freeName({ path }: { path: string }): string {
  let number = 2

  while (entryAt({ path: `${path}.${number}` })) {
    number++
  }

  return `${path}.${number}`
}

// Leaves what the project's own folder has identically, so only files that would be lost move.
async function moveOut({
  from,
  to,
  inProject,
}: {
  from: string
  to: string
  inProject: string
}): Promise<void> {
  const isFolder = (await lstat(from)).isDirectory()
  const alsoInProject = entryAt({ path: inProject })?.isDirectory()
  const alreadyThere = entryAt({ path: to })?.isDirectory()

  if (isFolder && (alsoInProject || alreadyThere)) {
    for (const name of await readdir(from)) {
      await moveOut({
        from: join(
          from,
          name,
        ),
        to: join(
          to,
          name,
        ),
        inProject: join(
          inProject,
          name,
        ),
      })
    }

    return
  }

  if (await identical({
    left: from,
    right: inProject,
  })) {
    return
  }

  await mkdir(
    dirname(to),
    PRIVATE,
  )

  if (entryAt({ path: to })) {
    await rename(
      to,
      freeName({ path: to }),
    )
  }

  await rename(
    from,
    to,
  )
}

export async function linksToCopy({ copy }: { copy: TaskCopy }): Promise<string> {
  return linksTo({
    folders: [copyFolder({ path: copy.path })],
    runQuietly: quietRunner(),
  })
}

const linkedNames = ({
  copy,
  links,
}: {
  copy: TaskCopy
  links: string
}): string[] => [
  ...new Set(linksInto({
    folder: copyFolder({ path: copy.path }),
    links,
  })),
]

async function moveIgnoredFiles({
  path,
  copy,
  to,
  builds,
  stay = [],
}: {
  path: string
  copy: TaskCopy
  to: string
  builds: boolean
  stay?: string[]
}): Promise<string[]> {
  const changes = await changesIn({ path })

  if (!changes) {
    throw new TitanError({
      code: 'COPY_FAILED',
      message: `git cannot list the ignored files of ${copy.path}`,
    })
  }

  for (const name of changes.ignored) {
    const from = join(
      path,
      name,
    )
    const linked = stay.some(link => reaches({
      entry: name,
      link,
    }))

    if (linked || !builds && await goesWithItsFolder({ path: from })) {
      continue
    }

    await moveOut({
      from,
      to: join(
        to,
        name,
      ),
      inProject: join(
        copy.project,
        name,
      ),
    })
  }

  return [
    ...changes.ignored,
    ...changes.untracked,
  ]
}

export async function emptyForPool({
  copy,
  task,
  links,
}: {
  copy: TaskCopy
  task: string
  links: string
}): Promise<void> {
  await moveIgnoredFiles({
    path: copy.path,
    copy,
    to: fromCopyFolder({ task }),
    builds: false,
    stay: linkedNames({
      copy,
      links,
    }),
  })
}

// `path` is where the copy or a worktree inside it is now, `inside` its old place within the copy.
export async function takeOutFiles({
  path,
  inside,
  copy,
  task,
  links,
  builds,
}: {
  path: string
  inside: string
  copy: TaskCopy
  task: string
  links: string
  builds: boolean
}): Promise<void> {
  const root = fromCopyFolder({ task })
  const to = join(
    root,
    inside,
  )
  const entries = await moveIgnoredFiles({
    path,
    copy,
    to,
    builds,
  })
  const names = linkedNames({
    copy,
    links,
  })
  const ownNames = inside ? names.filter(name => name.startsWith(`${inside}/`))
    .map(name => name.slice(inside.length + 1)) : names

  for (const link of ownNames) {
    const followed = entryAt({
      path: join(
        to,
        link,
      ),
    })

    if (followed || !existsSync(join(
      path,
      link,
    ))) {
      continue
    }

    // A page needs the files beside it, so new files are copied as Git lists them, by folder.
    const entry = entries.find(entry => reaches({
      entry,
      link,
    })) ?? link
    const from = join(
      path,
      entry,
    )
    const target = join(
      to,
      entry,
    )
    await mkdir(
      dirname(target),
      PRIVATE,
    )
    await cp(
      from,
      target,
      {
        recursive: true,
        force: false,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        // eslint-disable-next-line othrys/object-params -- Node owns the filter signature.
        filter: source => source === from || !LEFT_OUT.has(basename(source)),
      },
    )
  }

  const linksFollow = !inside && names.some(name => existsSync(join(
    root,
    name,
  )))

  if (linksFollow) {
    symlinkSync(
      root,
      copy.path,
      'junction',
    )
  }
}

export function filesFromCopy({ task }: { task: string }): string | undefined {
  const path = fromCopyFolder({ task })
  const holdsFiles = entryAt({ path })?.isDirectory() && readdirSync(path).length > 0

  return holdsFiles ? path : undefined
}
