import { chmod, cp, lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { othrysHome } from '#store/storage.ts'

const PREFIX = 'pre-upgrade-'
const BACKUPS_TO_KEEP = 5
const EXCLUDED_HOME_ENTRIES = new Set([
  'copies',
  'runtime',
  'logs',
  'backups',
])

async function hasGitMarker({ folder }: { folder: string }): Promise<boolean> {
  try {
    await lstat(join(
      folder,
      '.git',
    ))

    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }

    throw error
  }
}

export const backupsFolder = () => `${resolve(othrysHome())}-backups`

export async function backUpHome(): Promise<string> {
  const home = resolve(othrysHome())
  const folder = backupsFolder()
  const timestamp = new Date().toISOString()
    .replace(
      /[-:]/g,
      '',
    )
    .replace(
      /\.(\d+)Z$/,
      'Z-$1',
    )
  const stagingPrefix = '.pre-upgrade-partial-'
  let staging: string | undefined

  try {
    await mkdir(
      folder,
      {
        recursive: true,
        mode: 0o700,
      },
    )

    if (!(await lstat(folder)).isDirectory()) {
      throw new Error('The backup path must be a directory.')
    }

    await chmod(
      folder,
      0o700,
    )
    staging = await mkdtemp(join(
      folder,
      stagingPrefix,
    ))
    const target = join(
      folder,
      `${PREFIX}${timestamp}-${basename(staging).slice(stagingPrefix.length)}`,
    )
    await cp(
      home,
      staging,
      {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        // eslint-disable-next-line othrys/object-params -- fs.cp owns this signature.
        filter: async source => {
          if (dirname(source) === home && EXCLUDED_HOME_ENTRIES.has(basename(source))) {
            return false
          }

          const entry = await lstat(source)

          if (entry.isDirectory() && source !== home && await hasGitMarker({ folder: source })) {
            return false
          }

          return entry.isFile() || entry.isDirectory() || entry.isSymbolicLink()
        },
      },
    )
    await rename(
      staging,
      target,
    )
    staging = undefined

    const entries = await readdir(
      folder,
      { withFileTypes: true },
    )
    const older = entries.filter(entry => entry.isDirectory() && entry.name.startsWith(PREFIX))
      .map(entry => entry.name)
      .sort()
      .slice(
        0,
        -BACKUPS_TO_KEEP,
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
  } catch (error) {
    throw new Error(
      `Could not back up ${home} to ${folder}: ${(error as Error).message}`,
      { cause: error },
    )
  } finally {
    if (staging) {
      await rm(
        staging,
        {
          recursive: true,
          force: true,
        },
      )
    }
  }
}
