import { execFileSync } from 'node:child_process'
import { constants, cpSync, existsSync, lstatSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homeVersion, migrateOldLayout, NEW_LAYOUT_FORMAT, syncTree } from './layout-migration.ts'
import { privateDir, replaceFile, syncDirectory } from './storage.ts'

// What a home holds besides its data: repository copies, downloads, logs and the files of a running server.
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

function copyEntry({
  from,
  to,
}: {
  from: string
  to: string
}): void {
  // Node's clone flag copies every byte on macOS, so the system's cp makes the clone there.
  if (process.platform === 'darwin') {
    execFileSync(
      '/bin/cp',
      [
        '-cRp',
        from,
        to,
      ],
      { stdio: 'pipe' },
    )

    return
  }

  cpSync(
    from,
    to,
    {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      // eslint-disable-next-line othrys/object-params -- Node owns the filter signature.
      filter: source => {
        const entry = lstatSync(source)

        return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink()
      },
    },
  )
}

function dropSearchIndexes({ home }: { home: string }): void {
  const titans = join(
    home,
    'titans',
  )

  for (const titan of existsSync(titans) ? readdirSync(titans) : []) {
    for (const ending of [
      '',
      '-wal',
      '-shm',
    ]) {
      rmSync(
        join(
          titans,
          titan,
          `oracle.db${ending}`,
        ),
        { force: true },
      )
    }
  }
}

// Returns whether it saved a copy; one that is there already stays as it is.
export function backUpOldFormat({ home }: { home: string }): boolean {
  const backup = backupPath({ home })

  const hasData = DATA_BEFORE_FORMAT_2.some(name => existsSync(join(
    home,
    name,
  )))

  if (!hasData || !isOldFormat({ home }) || existsSync(backup)) {
    return false
  }

  const unfinished = `${backup}.unfinished`
  rmSync(
    unfinished,
    {
      recursive: true,
      force: true,
    },
  )

  try {
    privateDir({
      dir: unfinished,
      durable: true,
    })

    for (const name of readdirSync(home).filter(entry => holdsData({ name: entry }))) {
      copyEntry({
        from: join(
          home,
          name,
        ),
        to: join(
          unfinished,
          name,
        ),
      })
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

  return true
}

// Returns why there is no copy when one could not be saved. The start goes on then: the migration deletes nothing,
// and a server that stops here leaves the owner without the page that could say why.
export function upgradeOldFormat({ home }: { home: string }): { backupError?: Error } {
  let saved = false
  let backupError: Error | undefined

  try {
    saved = backUpOldFormat({ home })
  } catch (error) {
    backupError = error as Error
  }

  try {
    migrateOldLayout({ home })
  } catch (error) {
    // The home is as it was and may be used with the old version for long, so the next try needs a newer copy.
    if (saved && isOldFormat({ home })) {
      rmSync(
        backupPath({ home }),
        { recursive: true },
      )
    }

    throw error
  }

  return { ...(backupError ? { backupError } : {}) }
}
