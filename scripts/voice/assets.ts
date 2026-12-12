import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { VOICE_API_VERSION, VOICE_ASSET_LIMIT, VOICE_TARGETS, voiceAssetFilename, voiceManifestFilename } from '#voice/asset-source.ts'

const [
  operation,
  directory,
  version,
  binary,
] = process.argv.slice(2)

if (!directory || !version || ![
  'package',
  'manifest',
].includes(operation)) {
  throw new Error('Usage: assets.ts <package|manifest> <directory> <version> [binary]')
}

await mkdir(
  directory,
  { recursive: true },
)

if (operation === 'package') {
  if (!binary) {
    throw new Error('A compiled voice server is required')
  }

  const target = voiceAssetFilename({
    version,
    platform: process.platform,
    architecture: process.arch,
  })
  await copyFile(
    binary,
    join(
      directory,
      target,
    ),
  )
} else {
  const assets = []

  for (const target of VOICE_TARGETS) {
    const file = voiceAssetFilename({
      version,
      ...target,
    })
    const path = join(
      directory,
      file,
    )
    const stat = await lstat(path)

    if (!stat.isFile() || stat.size <= 0 || stat.size > VOICE_ASSET_LIMIT) {
      throw new Error(`Invalid native voice asset: ${file}`)
    }

    const checksum = createHash('sha256')

    for await (const chunk of createReadStream(path)) {
      checksum.update(chunk)
    }

    assets.push({
      ...target,
      version,
      file,
      bytes: stat.size,
      sha256: checksum.digest('hex'),
    })
  }

  await writeFile(
    join(
      directory,
      voiceManifestFilename({ version }),
    ),
    JSON.stringify(
      {
        v: 1,
        apiVersion: VOICE_API_VERSION,
        version,
        assets,
      },
      null,
      2,
    ),
  )
}
