import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { lstat, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Each release installs itself: its script names its own version, whatever main holds by then.
async function releaseInstaller({ version }: { version: string }): Promise<string> {
  const script = await readFile(
    join(
      import.meta.dirname,
      '../../install.sh',
    ),
    'utf8',
  )
  const unreleased = '\nRELEASE=\n'

  if (!script.includes(unreleased)) {
    throw new Error('install.sh has no empty RELEASE line to put the version in')
  }

  return script.replace(
    unreleased,
    `\nRELEASE=v${version}\n`,
  )
}

export async function prepareRelease({
  directory,
  version,
  baseUrl,
}: {
  directory: string
  version: string
  baseUrl: string
}) {
  const downloads = [
    'mac-arm64.dmg',
    'mac-x64.dmg',
    'linux-arm64.AppImage',
    'linux-x64.AppImage',
  ]

  const installers = downloads.map(download => ({
    name: `Othrys-${download}`,
    releaseName: `Othrys-${version}-${download}`,
  }))

  for (const {
    name,
    releaseName,
  } of installers) {
    const path = join(
      directory,
      name,
    )
    const installer = await lstat(path)

    if (!installer.isFile() || installer.size === 0) {
      throw new Error(`Expected a nonempty release download: ${name}`)
    }

    const destination = join(
      directory,
      releaseName,
    )

    if (lstatSync(
      destination,
      { throwIfNoEntry: false },
    )) {
      throw new Error(`Release download already exists: ${releaseName}`)
    }
  }

  await writeFile(
    join(
      directory,
      'install.sh',
    ),
    await releaseInstaller({ version }),
  )
  const manifests = await releaseManifests({
    directory,
    version,
    baseUrl,
  })

  for (const {
    name,
    releaseName,
  } of installers) {
    await rename(
      join(
        directory,
        name,
      ),
      join(
        directory,
        releaseName,
      ),
    )
  }

  return manifests
}

export async function releaseManifests({
  directory,
  version,
  baseUrl,
}: {
  directory: string
  version: string
  baseUrl: string
}) {
  if (!/^\d+\.\d+\.\d+(?:-canary\.\d+)?$/.test(version)) {
    throw new Error('Invalid Mac release version')
  }

  const manifests: {
    path: string
    contents: string
  }[] = []

  for (const architecture of [
    'arm64',
    'x64',
  ]) {
    const archive = `Othrys-mac-${architecture}.zip`
    const archivePath = join(
      directory,
      archive,
    )
    const checksum = createHash('sha256')
    let size = 0

    for await (const bytes of createReadStream(archivePath)) {
      size += bytes.length
      checksum.update(bytes)
    }

    if (size === 0) {
      throw new Error(`Empty Mac update archive: ${archive}`)
    }

    const path = join(
      directory,
      `Othrys-mac-${architecture}.json`,
    )
    manifests.push({
      path,
      contents: JSON.stringify(
        {
          currentRelease: version,
          releases: [
            {
              version,
              updateTo: {
                version,
                name: `Othrys ${version}`,
                url: `${baseUrl}/${archive}`,
                sha256: checksum.digest('hex'),
                size,
              },
            },
          ],
        },
        null,
        2,
      ),
    })
  }

  await Promise.all(manifests.map(({
    path,
    contents,
  }) => writeFile(
    path,
    contents,
  )))

  return manifests.map(({ path }) => path)
}
