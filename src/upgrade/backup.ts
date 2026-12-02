import { cp, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { othrysHome } from '#store/storage.ts'

const PREFIX = 'pre-upgrade-'
const KEPT = 5
// Disposable or rebuilt on their own: worker copies, runtime files, logs and older backups.
const SKIPPED = new Set([
  'copies',
  'runtime',
  'logs',
  'backups',
])

// The home's folder of backups sits beside it: ~/.othrys-backups for ~/.othrys.
export const backupsFolder = () => `${resolve(othrysHome())}-backups`

// Copies the home before an upgrade restarts on new code, and keeps only the newest KEPT backups.
export async function backUpHome(): Promise<string> {
  const home = resolve(othrysHome())
  const folder = backupsFolder()
  const target = join(
    folder,
    `${PREFIX}${new Date().toISOString()
      .replace(
        /[-:]|\.\d+/g,
        '',
      )}`,
  )

  const failure = ({ error }: { error: unknown }) => new Error(
    `Could not back up ${home} to ${target}: ${(error as Error).message}`,
    { cause: error },
  )

  try {
    // It holds the home's auth token and transcripts' words, so it is as private as the home.
    await mkdir(
      folder,
      {
        recursive: true,
        mode: 0o700,
      },
    )
  } catch (error) {
    throw failure({ error })
  }

  try {
    await cp(
      home,
      target,
      {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        // eslint-disable-next-line othrys/object-params -- fs.cp owns this signature.
        filter: async source => {
          if (dirname(source) === home && SKIPPED.has(basename(source))) {
            return false
          }

          // A server socket is no state to restore, and cp refuses to copy one.
          const entry = await lstat(source)

          return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink()
        },
      },
    )
  } catch (error) {
    // A partial copy would count among the backups kept and push out a whole one.
    await rm(
      target,
      {
        recursive: true,
        force: true,
      },
    )

    throw failure({ error })
  }

  const older = (await readdir(folder)).filter(name => name.startsWith(PREFIX))
    .sort()
    .slice(
      0,
      -KEPT,
    )

  for (const name of older) {
    await rm(
      join(
        folder,
        name,
      ),
      {
        recursive: true,
        force: true,
      },
    )
  }

  return target
}
