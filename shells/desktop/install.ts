import { access, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'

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

  if (source === installed) {
    return installed
  }

  try {
    const entry = await lstat(installed)

    if (!entry.isDirectory()) {
      throw new Error(`An unrelated installation exists at ${installed}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return copyInstallation({
        source,
        installed,
        applications,
      })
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

  if (manifest.name !== 'othrys-desktop') {
    throw new Error(`An unrelated installation exists at ${installed}`)
  }

  await access(
    join(
      installed,
      'Othrys',
    ),
    constants.X_OK,
  )
  await access(join(
    installed,
    'resources/app/server/dist/setup/desktop-entry.js',
  ))

  return installed
}
