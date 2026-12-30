import { constants, existsSync, lstatSync, readdirSync, symlinkSync, type Stats } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, readlink, rename } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { taskRuntimeDir, within } from '#store/paths.ts'
import { bytesOf, copyFolder, goesWithItsFolder, linksInto, packagesIn, type LinksTo, type TaskFolder } from '#tasks/leftovers.ts'
import { quietRunner } from '#tasks/run-quietly.ts'
import { changesIn } from '#tasks/unsaved-work.ts'
import { FROM_COPY, type TaskCopy } from './model.ts'

const PRIVATE = {
  recursive: true,
  mode: 0o700,
}
const NAMED_FILES = 10
const COMPARED_BYTES = 16 * 1024 * 1024
const NEW_FILES_IN_GIT_BYTES = 200 * 1000 * 1000
const LEFT_OUT = new Set([
  '.git',
  'node_modules',
])

const fromCopyFolder = ({ task }: { task: string }) => join(
  taskRuntimeDir({ task }),
  FROM_COPY,
)

// KEEP: a path below a plain file names nothing, but lstat throws for it.
function entryAt({ path }: { path: string }): Stats | undefined {
  try {
    return lstatSync(
      path,
      { throwIfNoEntry: false },
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') {
      return undefined
    }

    throw error
  }
}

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

type CopyEntry = ({
  from,
  to,
  skipFolders,
}: {
  from: string
  to: string
  skipFolders?: string[]
}) => Promise<void>

async function moveOutWhatProjectLacks({
  from,
  to,
  inProject,
  packages,
  copyEntry,
}: {
  copyEntry?: CopyEntry
  from: string
  to: string
  inProject: string
  packages: string[]
}): Promise<void> {
  if (packages.includes(from)) {
    return
  }

  const source = await lstat(from)

  if (source.isSymbolicLink() && resolve(
    dirname(from),
    await readlink(from),
  ) === to) {
    return
  }

  const holdsPackages = packages.some(path => within({
    root: from,
    path,
  }))
  const isFolder = source.isDirectory()
  const alsoInProject = entryAt({ path: inProject })?.isDirectory()
  const alreadyThere = entryAt({ path: to })?.isDirectory()

  if (isFolder && (copyEntry || alsoInProject || alreadyThere || holdsPackages)) {
    for (const name of await readdir(from)) {
      await moveOutWhatProjectLacks({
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
        packages,
        copyEntry,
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

  if (copyEntry) {
    await copyEntry({
      from,
      to,
    })
  } else {
    await rename(
      from,
      to,
    )
  }
}

export const linksToCopy = ({
  copy,
  linksTo,
}: {
  copy: TaskCopy
  linksTo: LinksTo
}): Promise<string> => linksTo({ folders: [copyFolder({ path: copy.path })] })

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

const linkedBelow = ({
  folder,
  copy,
  links,
}: {
  folder: TaskFolder
  copy: TaskCopy
  links: string
}): string[] => {
  const below = `${relative(
    folder.path,
    copy.path,
  )}/`

  return [
    ...new Set(linksInto({
      folder,
      links,
    }).filter(name => name.startsWith(below))
      .map(name => name.slice(below.length))),
  ]
}

export async function tooBigForGit({ path }: { path: string }): Promise<string[]> {
  const changes = await changesIn({ path })
  const names = changes?.untracked ?? []
  const pathOf = ({ name }: { name: string }) => join(
    path,
    name,
  )
  const sizes = await bytesOf({
    paths: names.map(name => pathOf({ name })),
    runQuietly: quietRunner(),
  })
  const largestFirst = names.map(name => ({
    name,
    bytes: sizes.get(pathOf({ name })) ?? 0,
  })).sort((
    left,
    right,
  ) => right.bytes - left.bytes)
  let left = largestFirst.reduce(
    (
      sum,
      { bytes },
    ) => sum + bytes,
    0,
  )
  const tooBig: string[] = []

  for (const {
    name,
    bytes,
  } of largestFirst) {
    if (left <= NEW_FILES_IN_GIT_BYTES) {
      break
    }

    tooBig.push(name)
    left -= bytes
  }

  return tooBig
}

async function moveFilesOutsideGit({
  path,
  copy,
  to,
  builds,
  stay = [],
  tooBig = [],
  copyEntry,
}: {
  copyEntry?: CopyEntry
  path: string
  copy: TaskCopy
  to: string
  builds: boolean
  stay?: string[]
  tooBig?: string[]
}): Promise<string[]> {
  const changes = await changesIn({ path })

  if (!changes) {
    throw new TitanError({
      code: 'COPY_FAILED',
      message: `git cannot list the ignored files of ${copy.path}`,
    })
  }

  const packages = builds ? [] : await packagesIn({
    path,
    runQuietly: quietRunner(),
  })

  for (const name of [
    ...changes.ignored,
    ...tooBig,
  ]) {
    const from = join(
      path,
      name,
    )
    const linked = stay.some(link => reaches({
      entry: name,
      link,
    }))

    if (linked || !tooBig.includes(name) && !builds && await goesWithItsFolder({ path: from })) {
      continue
    }

    await moveOutWhatProjectLacks({
      from,
      to: join(
        to,
        name,
      ),
      inProject: join(
        copy.project,
        name,
      ),
      packages,
      copyEntry,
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
  await moveFilesOutsideGit({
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

export async function takeOutFiles({
  path,
  inside,
  copy,
  task,
  links,
  builds,
  tooBig,
  to: destination,
  linkFolder,
  leaveLink = true,
  copyEntry,
}: {
  copyEntry?: CopyEntry
  path: string
  inside: string
  copy: TaskCopy
  task: string
  links: string
  builds: boolean
  tooBig: string[]
  to?: string
  linkFolder?: TaskFolder
  leaveLink?: boolean
}): Promise<void> {
  const root = fromCopyFolder({ task })
  const to = destination ?? join(
    root,
    inside,
  )
  const entries = await moveFilesOutsideGit({
    path,
    copy,
    to,
    builds,
    tooBig: inside ? [] : tooBig,
    copyEntry,
  })
  const names = linkFolder ? linkedBelow({
    folder: linkFolder,
    copy,
    links,
  }) : linkedNames({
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

    const listedWithItsFolder = copyEntry ? link : entries.find(entry => reaches({
      entry,
      link,
    })) ?? link
    const from = join(
      path,
      listedWithItsFolder,
    )
    const target = join(
      to,
      listedWithItsFolder,
    )
    await mkdir(
      dirname(target),
      PRIVATE,
    )

    if (copyEntry) {
      await copyEntry({
        from,
        to: target,
        skipFolders: [...LEFT_OUT],
      })
      continue
    }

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

  if (leaveLink && linksFollow) {
    symlinkSync(
      root,
      copy.path,
      'junction',
    )
  }
}

// KEEP: a folder the project has too says nothing by its name, so what is inside it is named instead.
function namesIn({
  folder,
  project,
  inside = '',
}: {
  folder: string
  project: string
  inside?: string
}): string[] {
  return readdirSync(
    join(
      folder,
      inside,
    ),
    { withFileTypes: true },
  ).flatMap(entry => {
    const name = join(
      inside,
      entry.name,
    )
    const projectHasFolder = entry.isDirectory() && entryAt({
      path: join(
        project,
        name,
      ),
    })?.isDirectory()

    return projectHasFolder ? namesIn({
      folder,
      project,
      inside: name,
    }) : [name]
  })
}

export function filesFromCopyText({
  task,
  project,
}: {
  task: string
  project: string
}): string | undefined {
  const folder = fromCopyFolder({ task })

  if (!entryAt({ path: folder })?.isDirectory()) {
    return undefined
  }

  const names = namesIn({
    folder,
    project,
  })
  const settingsFirst = [
    ...names.filter(name => basename(name).startsWith('.env')),
    ...names.filter(name => !basename(name).startsWith('.env')),
  ]
  const shown = settingsFirst.slice(
    0,
    NAMED_FILES,
  ).map(name => `\`${name}\``)
  const more = names.length - shown.length

  if (more > 0) {
    shown.push(`${more} more`)
  }

  return shown.length ? `files kept outside Git are in \`${folder}\`: ${shown.join(', ')}` : undefined
}
