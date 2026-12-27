import { access, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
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

  return copyInstallation({
    source,
    installed,
    applications,
  })
}

async function copyInstallation({
  source,
  installed,
  applications,
}: {
  source: string
  installed: string
  applications: string
}) {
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
    'bundle',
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

  const manifest = JSON.parse(await readFile(
    join(
      installed,
      'Contents/Resources/app/package.json',
    ),
    'utf8',
  ))

  if (manifest?.name !== 'othrys-desktop') {
    throw new Error(`An unrelated installation exists at ${installed}`)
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

export async function installLinuxDesktopApp({
  bundle,
  userHome,
}: {
  bundle: string
  userHome: string
}) {
  const applications = join(
    await realpath(userHome),
    '.local/share/othrys',
  )
  const installed = join(
    applications,
    'app',
  )
  const source = await realpath(bundle)
  const packaged = JSON.parse(await readFile(
    join(
      source,
      'resources/app/package.json',
    ),
    'utf8',
  ))

  if (packaged.installation === 'deb') {
    return source
  }

  try {
    const entry = await lstat(installed)

    if (!entry.isDirectory()) {
      throw new Error(`An unrelated installation exists at ${installed}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await copyInstallation({
        source,
        installed,
        applications,
      })

      return realpath(installed)
    }

    throw error
  }

  const manifest = JSON.parse(await readFile(
    join(
      installed,
      'resources/app/package.json',
    ),
    'utf8',
  ))

  if (manifest?.name !== 'othrys-desktop') {
    throw new Error(`An unrelated installation exists at ${installed}`)
  }

  const executable = join(
    installed,
    'Othrys',
  )
  const runtime = join(
    installed,
    'resources/app/server/dist/setup/desktop-entry.js',
  )
  const [
    executableEntry,
    runtimeEntry,
  ] = await Promise.all([
    stat(executable),
    stat(runtime),
  ])

  if (!executableEntry.isFile() || !runtimeEntry.isFile()) {
    throw new Error(`The Othrys runtime at ${installed} is incomplete`)
  }

  await access(
    executable,
    constants.X_OK,
  )
  await access(
    runtime,
    constants.R_OK,
  )

  return realpath(installed)
}
