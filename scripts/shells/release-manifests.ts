import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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

  const manifests: string[] = []

  for (const architecture of [
    'arm64',
    'x64',
  ]) {
    const archive = `Othrys-mac-${architecture}.zip`
    const bytes = await readFile(join(
      directory,
      archive,
    ))

    if (bytes.length === 0) {
      throw new Error(`Empty Mac update archive: ${archive}`)
    }

    const manifest = join(
      directory,
      `Othrys-mac-${architecture}.json`,
    )
    await writeFile(
      manifest,
      JSON.stringify(
        {
          currentRelease: version,
          releases: [
            {
              version,
              updateTo: {
                version,
                name: `Othrys ${version}`,
                url: `${baseUrl}/${archive}`,
                sha256: createHash('sha256').update(bytes)
                  .digest('hex'),
                size: bytes.length,
              },
            },
          ],
        },
        null,
        2,
      ),
    )
    manifests.push(manifest)
  }

  return manifests
}
