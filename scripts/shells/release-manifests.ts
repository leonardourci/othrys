import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function versionDownloads({
  directory,
  version,
}: {
  directory: string
  version: string
}) {
  for (const download of [
    'mac-arm64.dmg',
    'mac-x64.dmg',
    'linux-arm64.AppImage',
    'linux-x64.AppImage',
  ]) {
    const path = join(
      directory,
      `Othrys-${download}`,
    )

    if ((await stat(path)).size === 0) {
      throw new Error(`Empty release download: Othrys-${download}`)
    }

    await rename(
      path,
      join(
        directory,
        `Othrys-${version}-${download}`,
      ),
    )
  }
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
