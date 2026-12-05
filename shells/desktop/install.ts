import { cp, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function installDesktopApp({
  bundle,
  userHome,
}: {
  bundle: string
  userHome: string
}) {
  const applications = join(
    await realpath(userHome),
    'Applications',
  )
  const installed = join(
    applications,
    'Othrys.app',
  )
  const source = await realpath(bundle)

  if (source.startsWith('/Applications/') || source === installed) {
    return source
  }

  async function requireAbsent() {
    try {
      await lstat(installed)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return
      }

      throw error
    }

    throw new Error(`Othrys is already installed at ${installed}`)
  }

  await requireAbsent()
  await mkdir(
    applications,
    { recursive: true },
  )
  const staging = await mkdtemp(join(
    applications,
    '.othrys-install-',
  ))
  const staged = join(
    staging,
    'Othrys.app',
  )

  try {
    await cp(
      source,
      staged,
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    )
    await requireAbsent()
    await rename(
      staged,
      installed,
    )
  } finally {
    await rm(
      staging,
      {
        recursive: true,
        force: true,
      },
    )
  }

  return installed
}

export async function replaceDesktopApp({
  bundle,
  installed,
}: {
  bundle: string
  installed: string
}) {
  const existing = await lstat(installed).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  })

  if (!existing) {
    return false
  }

  if (!existing.isDirectory() || existing.isSymbolicLink()) {
    throw new Error('The installed Othrys app must be a directory')
  }

  const staging = await mkdtemp(join(
    dirname(installed),
    '.othrys-refresh-',
  ))
  const staged = join(
    staging,
    'Othrys.app',
  )
  const previous = join(
    staging,
    'previous.app',
  )
  let cleanStaging = true

  try {
    await cp(
      bundle,
      staged,
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    )
    await rename(
      installed,
      previous,
    )

    try {
      await rename(
        staged,
        installed,
      )
    } catch (error) {
      cleanStaging = false
      await rename(
        previous,
        installed,
      ).catch(restoreError => {
        throw new Error(
          `Could not restore Othrys; the previous app remains at ${previous}`,
          { cause: restoreError },
        )
      })
      cleanStaging = true
      throw error
    }
  } finally {
    if (cleanStaging) {
      await rm(
        staging,
        {
          recursive: true,
          force: true,
        },
      )
    }
  }

  return true
}
