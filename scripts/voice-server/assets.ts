import { VOICE_API_VERSION } from '#voice/protocol.ts'
import { createHash } from 'node:crypto'
import { readBuildVersion } from '#cli/version.ts'
import { createReadStream } from 'node:fs'
import { appendFile, copyFile, lstat, mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { VOICE_ASSET_LIMIT, VOICE_CANARY_MANIFEST, VOICE_TARGETS, voiceAssetFilename, voiceCanaryArtifactName, voiceManifestFilename } from '#voice/asset-source.ts'

const [
  operation,
  directory,
  requestedVersion,
  requestedBinary,
  buildDirectory = 'apps/voice-server/target/othrys-build',
] = process.argv.slice(2)
const version = requestedVersion ?? (operation === 'canary' ? createRequire(import.meta.url)('../../package.json').version as string : undefined)
const executable = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
const binary = requestedBinary ?? (operation === 'canary' ? join(
  'apps/voice-server/target/release',
  executable,
) : undefined)

if (!directory || !version || ![
  'package',
  'manifest',
  'canary',
].includes(operation)) {
  throw new Error('Usage: assets.ts <package|manifest|canary> <directory> [version] [binary] [build record directory]')
}

await mkdir(
  directory,
  { recursive: true },
)

async function describe({
  directory,
  version,
  platform,
  architecture,
}: {
  directory: string
  version: string
  platform: string
  architecture: string
}) {
  const file = voiceAssetFilename({
    version,
    platform,
    architecture,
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

  return {
    platform,
    architecture,
    version,
    file,
    bytes: stat.size,
    sha256: checksum.digest('hex'),
  }
}

if (operation === 'manifest') {
  const assets = []

  for (const target of VOICE_TARGETS) {
    assets.push(await describe({
      directory,
      version,
      ...target,
    }))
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
} else {
  if (!binary) {
    throw new Error('A compiled voice server is required')
  }

  const target = {
    platform: process.platform,
    architecture: process.arch,
  }
  const file = voiceAssetFilename({
    version,
    ...target,
  })
  await copyFile(
    binary,
    join(
      directory,
      file,
    ),
  )

  if (operation === 'canary') {
    const build = readBuildVersion({ out: buildDirectory })

    if (!build?.commit || !build.voiceProgram) {
      throw new Error('Prepare the exact voice build record before packaging')
    }

    const commit = build.commit
    const fingerprint = build.voiceProgram
    const asset = await describe({
      directory,
      version,
      ...target,
    })
    await writeFile(
      join(
        directory,
        VOICE_CANARY_MANIFEST,
      ),
      JSON.stringify({
        v: 1,
        apiVersion: VOICE_API_VERSION,
        fingerprint,
        commit,
        asset,
      }),
    )

    if (process.env.GITHUB_OUTPUT) {
      await appendFile(
        process.env.GITHUB_OUTPUT,
        `artifact=${voiceCanaryArtifactName({
          fingerprint,
          ...target,
        })}\nfile=${file}\nmanifest=${VOICE_CANARY_MANIFEST}\n`,
      )
    }
  }
}
