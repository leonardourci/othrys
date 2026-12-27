import { spawnSync } from 'node:child_process'
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { homeVersion, migrateOldLayout, NEW_LAYOUT_FORMAT, syncTree } from './layout-migration.ts'
import { privateDir, replaceFile, syncDirectory } from './storage.ts'

export const NOT_DATA_NAMES = new Set([
  'copies',
  'worktrees',
  'backups',
  'logs',
  'voice',
  'android-update',
  'runtime',
  'scratch',
  'hooks',
  'token',
  'server.json',
  'server.lock',
  'server.startup.json',
  'startup-boot.json',
  'server-startup.sqlite',
  'service.log',
])
export const NOT_DATA_PREFIXES = [
  'server.sock',
  'sandbox-',
]
const DATA_BEFORE_FORMAT_2 = [
  'settings.json',
  'titans',
  'memory',
]
const FOLDERS_THE_UPGRADE_WRITES_INTO = new Set([
  'titans',
  'projects',
  'memory',
  'documents',
])
const ABOUT = `# This home before Othrys 0.6.0 changed it

Othrys saved this copy of your settings, Titans, tasks, memory and documents once, before it changed the home to format ${NEW_LAYOUT_FORMAT}. Othrys never reads or changes it again.

Keep it for as long as you may want to go back to Othrys 0.5.0. The steps are in https://github.com/leonardourci/othrys/blob/main/docs/data.md#going-back-to-othrys-050
`

const backupPath = ({ home }: { home: string }) => join(
  resolve(home),
  'backups',
  `before-format-${NEW_LAYOUT_FORMAT}`,
)

const isOldFormat = ({ home }: { home: string }) => (homeVersion({ home }) ?? 1) < NEW_LAYOUT_FORMAT

const holdsData = ({ name }: { name: string }) => !NOT_DATA_NAMES.has(name)
  && !NOT_DATA_PREFIXES.some(prefix => name.startsWith(prefix))

// KEEP: Node's clone flag copies every byte on macOS.
function clonedBySystem({
  from,
  to,
}: {
  from: string
  to: string
}): boolean {
  const {
    status,
    stderr,
  } = spawnSync(
    '/bin/cp',
    [
      '-cRp',
      from,
      to,
    ],
    { encoding: 'utf8' },
  )

  if (status === 0 && !stderr) {
    return true
  }

  rmSync(
    to,
    {
      recursive: true,
      force: true,
    },
  )

  return false
}

function canRead({
  path,
  isDirectory,
}: {
  path: string
  isDirectory: boolean
}): boolean {
  try {
    accessSync(
      path,
      isDirectory ? constants.R_OK | constants.X_OK : constants.R_OK,
    )

    return true
  } catch {
    return false
  }
}

function copyEntry({
  from,
  to,
  skipped,
}: {
  from: string
  to: string
  skipped: string[]
}): void {
  if (process.platform === 'darwin' && clonedBySystem({
    from,
    to,
  })) {
    return
  }

  const entry = lstatSync(from)

  if (entry.isSymbolicLink()) {
    symlinkSync(
      readlinkSync(from),
      to,
    )

    return
  }

  const canBeCopied = (entry.isFile() || entry.isDirectory()) && canRead({
    path: from,
    isDirectory: entry.isDirectory(),
  })

  if (!canBeCopied) {
    skipped.push(from)

    return
  }

  if (entry.isFile()) {
    copyFileSync(
      from,
      to,
      constants.COPYFILE_FICLONE,
    )
  } else {
    mkdirSync(
      to,
      { mode: entry.mode | 0o700 },
    )

    for (const name of readdirSync(from)) {
      copyEntry({
        from: join(
          from,
          name,
        ),
        to: join(
          to,
          name,
        ),
        skipped,
      })
    }
  }

  utimesSync(
    to,
    entry.atime,
    entry.mtime,
  )
}

function dropSearchIndexes({ home }: { home: string }): void {
  const titans = join(
    home,
    'titans',
  )

  if (!existsSync(titans)) {
    return
  }

  const folders = readdirSync(
    titans,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory())

  for (const { name } of folders) {
    for (const ending of [
      '',
      '-wal',
      '-shm',
    ]) {
      rmSync(
        join(
          titans,
          name,
          `oracle.db${ending}`,
        ),
        { force: true },
      )
    }
  }
}

export function backUpOldFormat({ home }: { home: string }): { skipped: string[] } | undefined {
  const backup = backupPath({ home })

  const hasData = DATA_BEFORE_FORMAT_2.some(name => existsSync(join(
    home,
    name,
  )))

  if (!hasData || !isOldFormat({ home }) || existsSync(backup)) {
    return undefined
  }

  const unfinished = `${backup}.unfinished`
  rmSync(
    unfinished,
    {
      recursive: true,
      force: true,
    },
  )

  const skipped: string[] = []

  try {
    privateDir({
      dir: unfinished,
      durable: true,
    })

    for (const name of readdirSync(home).filter(entry => holdsData({ name: entry }))) {
      const path = join(
        home,
        name,
      )
      const isLinkedFolder = FOLDERS_THE_UPGRADE_WRITES_INTO.has(name)
        && lstatSync(path).isSymbolicLink()
        && existsSync(path)
      const source = isLinkedFolder ? realpathSync(path) : path
      const skippedBefore = skipped.length
      copyEntry({
        from: source,
        to: join(
          unfinished,
          name,
        ),
        skipped,
      })

      for (let index = skippedBefore; index < skipped.length; index++) {
        skipped[index] = join(
          path,
          relative(
            source,
            skipped[index]!,
          ),
        )
      }
    }

    dropSearchIndexes({ home: unfinished })
    replaceFile({
      path: join(
        unfinished,
        'ABOUT-THIS-COPY.md',
      ),
      text: ABOUT,
    })
    syncTree({ dir: unfinished })
    renameSync(
      unfinished,
      backup,
    )
    syncDirectory({
      dir: join(
        resolve(home),
        'backups',
      ),
    })
  } catch (error) {
    rmSync(
      unfinished,
      {
        recursive: true,
        force: true,
      },
    )

    throw error
  }

  return {
    skipped: skipped.map(path => relative(
      home,
      path,
    )),
  }
}

export function upgradeOldFormat({ home }: { home: string }): {
  backupError?: Error
  skipped: string[]
} {
  let saved: ReturnType<typeof backUpOldFormat>
  let backupError: Error | undefined

  try {
    saved = backUpOldFormat({ home })
  } catch (error) {
    backupError = error as Error
  }

  try {
    migrateOldLayout({ home })
  } catch (error) {
    // KEEP: the old version may go on with this home, and a copy is never overwritten, so the next try needs a newer one.
    const stillFormat1 = isOldFormat({ home })

    if (saved && stillFormat1) {
      rmSync(
        backupPath({ home }),
        {
          recursive: true,
          force: true,
        },
      )
    }

    throw error
  }

  return {
    backupError,
    skipped: saved?.skipped ?? [],
  }
}
