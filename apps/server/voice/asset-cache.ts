import { VOICE_API_VERSION } from './protocol.ts'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdtemp, open, readdir, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { VOICE_CANARY_WORKFLOW, VoiceAssetUnavailable, voiceCanaryArtifactName, voiceAssetRecord, type VoiceAsset } from './asset-source.ts'
import { downloadCanaryArtifact } from '#upgrade/artifacts.ts'

const DOWNLOAD_TIMEOUT_MS = 60 * 60_000
const CHUNK_TIMEOUT_MS = 45_000
const RECORD_LIMIT = 16 * 1024
const DOWNLOADED = /^([a-f0-9]{64})(?:\.partial)?$/
class VoiceProgramIntegrityError extends Error {}

const PROGRAM = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'

async function readChunk({ reader }: { reader: ReadableStreamDefaultReader<Uint8Array> }) {
  let timer: NodeJS.Timeout | undefined

  try {
    const timeout = new Promise<never>((
      _,
      reject,
    ) => {
      timer = setTimeout(
        () => reject(new Error('Voice server download stalled')),
        CHUNK_TIMEOUT_MS,
      )
      timer.unref()
    })

    return await Promise.race([
      reader.read(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function voiceAssetCache({
  platform = process.platform,
  architecture = process.arch,
  fingerprint,
  version,
}: {
  platform?: string
  architecture?: string
  fingerprint?: string
  version?: string
} = {}) {
  const directory = join(
    othrysHome(),
    'voice',
    'server',
    `${platform}-${architecture}`,
  )
  const record = join(
    directory,
    'install.json',
  )
  let verified: {
    path: string
    size: number
    mtime: number
    ctime: number
    inode: number
    device: number
  } | undefined
  const paths = ({ asset }: { asset: Pick<VoiceAsset, 'sha256'> }) => ({
    binary: join(
      directory,
      asset.sha256,
      PROGRAM,
    ),
    partial: join(
      directory,
      `${asset.sha256}.partial`,
    ),
  })

  const checksum = async ({
    path,
    asset,
  }: {
    path: string
    asset: Pick<VoiceAsset, 'bytes' | 'sha256'>
  }) => {
    const size = await lstat(path)

    if (!size.isFile() || size.size !== asset.bytes) {
      throw new VoiceProgramIntegrityError('Voice server size did not match its manifest')
    }

    const hash = createHash('sha256')

    for await (const chunk of createReadStream(path)) {
      hash.update(chunk)
    }

    if (hash.digest('hex') !== asset.sha256) {
      throw new VoiceProgramIntegrityError('Voice server checksum did not match its manifest')
    }

    return {
      path,
      size: size.size,
      mtime: size.mtimeMs,
      ctime: size.ctimeMs,
      inode: size.ino,
      device: size.dev,
    }
  }

  const recorded = async () => {
    let text: string

    try {
      const size = await lstat(record)

      if (!size.isFile() || size.size > RECORD_LIMIT) {
        return undefined
      }

      text = await readFile(
        record,
        'utf8',
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }

      throw error
    }

    let saved: unknown

    try {
      saved = JSON.parse(text)
    } catch {
      return undefined
    }

    const format = saved as {
      v?: unknown
      apiVersion?: unknown
    } | null
    const asset = voiceAssetRecord({ value: saved })

    const targetMatches = asset?.platform === platform && asset.architecture === architecture

    if (!asset || !targetMatches || format?.v !== 1) {
      return undefined
    }

    const answers = format.apiVersion === VOICE_API_VERSION
    const versionMatches = version === undefined || asset.version === version

    const identityMatches = fingerprint === undefined
      ? asset.commit === undefined && asset.fingerprint === undefined
      : asset.fingerprint === fingerprint

    return {
      asset,
      answers,
      usable: answers && versionMatches && identityMatches,
    }
  }

  const checkedProgram = async ({ asset }: { asset: Omit<VoiceAsset, 'url'> }) => {
    const path = paths({ asset }).binary

    try {
      const size = await lstat(path)

      const previous = verified
      const sameIdentity = previous?.inode === size.ino && previous.device === size.dev
      const sameFile = previous?.path === path && sameIdentity
      const sameSize = size.size === asset.bytes && previous?.size === size.size
      const sameTimes = previous?.mtime === size.mtimeMs && previous.ctime === size.ctimeMs
      const unchanged = size.isFile() && sameFile && sameSize && sameTimes

      if (!unchanged) {
        verified = await checksum({
          path,
          asset,
        })
      }
    } catch (error) {
      if (error instanceof VoiceProgramIntegrityError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }

      throw error
    }

    return {
      path,
      asset,
    }
  }

  return {
    // An earlier program on record means the owner of this home already agreed to a download.
    async outdated() {
      return (await recorded())?.usable === false
    },
    async installed() {
      const program = await recorded()

      return program?.usable ? checkedProgram(program) : undefined
    },
    async earlier() {
      const program = await recorded()

      return program?.answers && !program.usable ? checkedProgram(program) : undefined
    },
    async download({
      asset,
      signal,
      progress,
    }: {
      asset: VoiceAsset
      signal: AbortSignal
      progress({
        bytes,
        verifying,
      }: {
        bytes: number
        verifying: boolean
      }): void
    }) {
      privateDir({ dir: directory })
      const {
        binary,
        partial,
      } = paths({ asset })

      if (asset.fingerprint) {
        const staged = await mkdtemp(join(
          directory,
          'artifact-',
        ))

        try {
          const unavailable = await downloadCanaryArtifact({
            directory: staged,
            commit: asset.commit,
            run: asset.artifactRun,
            workflow: VOICE_CANARY_WORKFLOW,
            name: voiceCanaryArtifactName({
              ...asset,
              fingerprint: asset.fingerprint,
            }),
            signal,
          })

          if (unavailable) {
            throw new VoiceAssetUnavailable(unavailable)
          }

          const source = join(
            staged,
            asset.file,
          )
          const stat = await lstat(source)

          if (!stat.isFile() || stat.size !== asset.bytes) {
            throw new VoiceProgramIntegrityError('Invalid voice program artifact size.')
          }

          await copyFile(
            source,
            partial,
          )
          progress({
            bytes: asset.bytes,
            verifying: false,
          })
        } finally {
          await rm(
            staged,
            {
              recursive: true,
              force: true,
            },
          )
        }
      }

      const file = await open(
        partial,
        'a',
        0o600,
      )
      let received: number

      try {
        received = (await file.stat()).size

        if (received > asset.bytes) {
          await file.truncate(0)
          received = 0
        }

        if (received < asset.bytes) {
          const response = await fetch(
            asset.url,
            {
              signal: AbortSignal.any([
                signal,
                AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
              ]),
              headers: { range: `bytes=${received}-` },
            },
          )

          if (!response.ok || !response.body) {
            await response.body?.cancel()
            throw new Error('Voice server download failed')
          }

          if (response.status === 206) {
            const range = response.headers.get('content-range') ?? ''

            const matchesRange = range.startsWith(`bytes ${received}-`) && range.endsWith(`/${asset.bytes}`)

            if (!matchesRange) {
              await response.body.cancel()
              throw new Error('Voice server download returned an invalid range')
            }
          } else if (received > 0) {
            await file.truncate(0)
            received = 0
          }

          const reader = response.body.getReader()

          try {
            for (;;) {
              const chunk = await readChunk({ reader })

              if (chunk.done) {
                break
              }

              received += chunk.value.byteLength

              if (received > asset.bytes) {
                throw new Error('Voice server download exceeded its manifest size')
              }

              await file.writeFile(chunk.value)
              progress({
                bytes: received,
                verifying: false,
              })
            }
          } finally {
            await reader.cancel()
          }
        }

        await file.sync()
      } finally {
        await file.close()
      }

      progress({
        bytes: received,
        verifying: true,
      })

      try {
        await checksum({
          path: partial,
          asset,
        })
      } catch (error) {
        if (error instanceof VoiceProgramIntegrityError && received === asset.bytes) {
          await rm(
            partial,
            { force: true },
          )
        }

        throw error
      }

      privateDir({
        dir: join(
          directory,
          asset.sha256,
        ),
      })
      await chmod(
        partial,
        0o755,
      )
      await rename(
        partial,
        binary,
      )
      replaceFile({
        path: record,
        text: JSON.stringify({
          v: 1,
          apiVersion: VOICE_API_VERSION,
          ...asset,
        }),
      })
      verified = await checksum({
        path: binary,
        asset,
      })

      return binary
    },
    async removeOlder() {
      const program = await recorded()

      if (!program?.usable) {
        return
      }

      for (const name of await readdir(directory)) {
        const sha256 = DOWNLOADED.exec(name)?.[1]

        if (!sha256 || sha256 === program.asset.sha256) {
          continue
        }

        const older = paths({ asset: { sha256 } })
        await rm(
          older.partial,
          { force: true },
        )
        let folder

        try {
          folder = await lstat(dirname(older.binary))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            continue
          }

          throw error
        }

        if (!folder.isDirectory()) {
          continue
        }

        await rm(
          older.binary,
          { force: true },
        )

        try {
          await rmdir(dirname(older.binary))
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code

          if (code !== 'ENOENT' && code !== 'ENOTEMPTY') {
            throw error
          }
        }
      }
    },
  }
}
