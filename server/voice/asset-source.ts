import { VOICE_API_VERSION } from './protocol.ts'
import { RELEASE_TAG, runningVersion, type OthrysVersion } from '#cli/version.ts'
import { mkdtemp, lstat, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadCanaryArtifact, type CanaryArtifactSource } from '#upgrade/artifacts.ts'

export const VOICE_ASSET_LIMIT = 200 * 1024 * 1024
const MANIFEST_LIMIT = 64 * 1024
const SOURCE_TIMEOUT_MS = 20_000
const RELEASE_URL = 'https://api.github.com/repos/leonardourci/othrys/releases/tags/'

export interface VoiceAsset {
  platform: string
  architecture: string
  version: string
  file: string
  bytes: number
  sha256: string
  url: string
  commit?: string
  fingerprint?: string
  artifactRun?: number
}

export const VOICE_TARGETS = [
  {
    platform: 'darwin',
    architecture: 'arm64',
  },
  {
    platform: 'darwin',
    architecture: 'x64',
  },
  {
    platform: 'linux',
    architecture: 'x64',
  },
  {
    platform: 'linux',
    architecture: 'arm64',
  },
  {
    platform: 'win32',
    architecture: 'x64',
  },
] as const

export function voiceAssetFilename({
  version,
  platform,
  architecture,
}: Pick<VoiceAsset, 'version' | 'platform' | 'architecture'>) {
  const names: Record<string, string> = {
    darwin: 'macos',
    linux: 'linux',
    win32: 'windows',
  }
  const name = names[platform]

  if (!name || !VOICE_TARGETS.some(target => target.platform === platform && target.architecture === architecture) || !RELEASE_TAG.test(`v${version}`)) {
    throw new Error('Unsupported voice server target or version')
  }

  return `othrys-voice-server-${version}-${name}-${architecture}${platform === 'win32' ? '.exe' : ''}`
}

export const voiceManifestFilename = ({ version }: { version: string }) => `othrys-voice-${version}.json`

export function voiceAssetRecord({ value }: { value: unknown }): Omit<VoiceAsset, 'url'> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }

  const asset = value as Record<string, unknown>

  if (typeof asset.platform !== 'string' || typeof asset.architecture !== 'string' || typeof asset.version !== 'string' || typeof asset.file !== 'string' || typeof asset.sha256 !== 'string') {
    return undefined
  }

  if (typeof asset.bytes !== 'number' || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || asset.bytes > VOICE_ASSET_LIMIT || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
    return undefined
  }

  try {
    const expected = voiceAssetFilename({
      version: asset.version,
      platform: asset.platform,
      architecture: asset.architecture,
    })

    if (asset.file !== expected) {
      return undefined
    }
  } catch {
    return undefined
  }

  const record: Omit<VoiceAsset, 'url'> = {
    platform: asset.platform,
    architecture: asset.architecture,
    version: asset.version,
    file: asset.file,
    bytes: asset.bytes,
    sha256: asset.sha256,
  }

  const canary = asset.commit !== undefined
    || asset.fingerprint !== undefined
    || asset.artifactRun !== undefined

  if (canary) {
    if (typeof asset.commit !== 'string' || !/^[a-f0-9]{40}$/.test(asset.commit)) {
      return undefined
    }

    record.commit = asset.commit
  }

  if (asset.fingerprint !== undefined) {
    if (typeof asset.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(asset.fingerprint)) {
      return undefined
    }

    record.fingerprint = asset.fingerprint
  }

  if (asset.artifactRun !== undefined) {
    if (typeof asset.artifactRun !== 'number' || !Number.isSafeInteger(asset.artifactRun) || asset.artifactRun <= 0) {
      return undefined
    }

    record.artifactRun = asset.artifactRun
  }

  if (asset.fingerprint !== undefined && record.artifactRun === undefined) {
    return undefined
  }

  return record
}

export const VOICE_CANARY_WORKFLOW = 'voice-build.yml'
export const VOICE_CANARY_MANIFEST = 'voice-program.json'

export class VoiceAssetUnavailable extends Error {}

export function voiceCanaryArtifactName({
  fingerprint,
  platform,
  architecture,
}: {
  fingerprint: string
  platform: string
  architecture: string
}) {
  return `othrys-voice-${fingerprint}-${platform}-${architecture}`
}

async function readCanaryAsset({
  fingerprint,
  platform,
  architecture,
  signal,
}: {
  fingerprint?: string
  platform: string
  architecture: string
  signal: AbortSignal
}): Promise<VoiceAsset> {
  if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new VoiceAssetUnavailable('The canary voice program fingerprint is unavailable.')
  }

  const directory = await mkdtemp(join(
    tmpdir(),
    'othrys-voice-metadata-',
  ))

  try {
    const program = voiceCanaryArtifactName({
      fingerprint,
      platform,
      architecture,
    })
    let source: CanaryArtifactSource | undefined
    const unavailable = await downloadCanaryArtifact({
      directory,
      workflow: VOICE_CANARY_WORKFLOW,
      name: `${program}-manifest`,
      requiredNames: [program],
      onSource: ({ source: selected }) => {
        source = selected
      },
      signal,
    })

    if (unavailable) {
      throw new VoiceAssetUnavailable(unavailable)
    }

    if (!source) {
      throw new Error('The voice program build source is unavailable')
    }

    const path = join(
      directory,
      VOICE_CANARY_MANIFEST,
    )
    const stat = await lstat(path)

    if (!stat.isFile() || stat.size > MANIFEST_LIMIT) {
      throw new Error('Invalid voice program manifest size.')
    }

    const manifest = JSON.parse(await readFile(
      path,
      'utf8',
    )) as {
      v?: unknown
      apiVersion?: unknown
      fingerprint?: unknown
      commit?: unknown
      asset?: unknown
    } | null
    const compatible = manifest?.v === 1 && manifest.apiVersion === VOICE_API_VERSION
    const commit = manifest?.commit
    const producer = typeof commit === 'string' && /^[a-f0-9]{40}$/.test(commit)

    const inputsMatch = compatible && producer
      && commit === source.commit
      && manifest?.fingerprint === fingerprint

    if (!inputsMatch) {
      throw new Error('The voice program manifest does not match these voice inputs.')
    }

    const asset = voiceAssetRecord({ value: manifest.asset })

    if (!asset || asset.platform !== platform || asset.architecture !== architecture) {
      throw new Error('Invalid voice program asset.')
    }

    return {
      ...asset,
      fingerprint,
      commit,
      artifactRun: source.run,
      url: '',
    }
  } finally {
    await rm(
      directory,
      {
        recursive: true,
        force: true,
      },
    )
  }
}

async function readJson({
  url,
  signal,
}: {
  url: string
  signal: AbortSignal
}): Promise<unknown> {
  const response = await fetch(
    url,
    {
      signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'Othrys voice',
      },
    },
  )

  if (response.status === 404) {
    throw new VoiceAssetUnavailable('The voice server is unavailable for this Othrys release.')
  }

  if (!response.ok || !response.body) {
    throw new Error('Voice server release metadata is unavailable')
  }

  let size = 0
  const chunks: Uint8Array[] = []

  for await (const chunk of response.body) {
    size += chunk.byteLength

    if (size > MANIFEST_LIMIT) {
      throw new Error('Voice server release metadata is too large')
    }

    chunks.push(chunk)
  }

  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function readVoiceAsset({
  releaseUrl,
  version: build = runningVersion,
  platform = process.platform,
  architecture = process.arch,
  signal,
}: {
  releaseUrl?: string
  version?: OthrysVersion
  platform?: string
  architecture?: string
  signal?: AbortSignal
}): Promise<VoiceAsset | undefined> {
  const supported = VOICE_TARGETS.some(target => {
    return target.platform === platform && target.architecture === architecture
  })

  if (!supported) {
    return undefined
  }

  const timeout = AbortSignal.timeout(SOURCE_TIMEOUT_MS)
  const bounded = signal ? AbortSignal.any([
    signal,
    timeout,
  ]) : timeout

  if (!releaseUrl && build.label.includes('-canary.')) {
    return readCanaryAsset({
      fingerprint: build.voiceProgram,
      platform,
      architecture,
      signal: bounded,
    })
  }

  if (!releaseUrl && !RELEASE_TAG.test(build.label)) {
    throw new VoiceAssetUnavailable('The stable Othrys release is unavailable for voice input.')
  }

  const sourceUrl = releaseUrl ?? `${RELEASE_URL}${build.label}`
  const release = await readJson({
    url: sourceUrl,
    signal: bounded,
  }) as {
    tag_name?: unknown
    assets?: unknown
  }

  if (typeof release.tag_name !== 'string' || !RELEASE_TAG.test(release.tag_name) || !Array.isArray(release.assets)) {
    throw new Error('Invalid voice server release')
  }

  if (!releaseUrl && release.tag_name !== build.label) {
    throw new Error('The voice program release does not match this Othrys release.')
  }

  const version = release.tag_name.slice(1)
  const metadata = release.assets.find((value: unknown) => typeof value === 'object' && value !== null && 'name' in value && value.name === voiceManifestFilename({ version })) as { browser_download_url?: unknown } | undefined

  if (!metadata) {
    if (!releaseUrl) {
      throw new VoiceAssetUnavailable(`The voice server is unavailable for ${build.label}.`)
    }

    return undefined
  }

  if (typeof metadata.browser_download_url !== 'string') {
    throw new Error('Invalid voice server manifest location')
  }

  const manifestUrl = new URL(metadata.browser_download_url)
  const source = new URL(sourceUrl)
  const localFixture = source.protocol === 'http:' && source.hostname === '127.0.0.1' && manifestUrl.origin === source.origin
  const releasePrefix = `https://github.com/leonardourci/othrys/releases/download/${release.tag_name}/`

  if (!localFixture && !manifestUrl.href.startsWith(releasePrefix)) {
    throw new Error('Invalid voice server manifest origin')
  }

  const manifest = await readJson({
    url: manifestUrl.href,
    signal: bounded,
  }) as {
    v?: unknown
    apiVersion?: unknown
    version?: unknown
    assets?: unknown
  }

  const schemaMatches = manifest.v === 1 && manifest.apiVersion === VOICE_API_VERSION
  const compatible = schemaMatches && manifest.version === version

  if (!compatible || !Array.isArray(manifest.assets)) {
    throw new Error('Incompatible voice server manifest')
  }

  const selected = manifest.assets.find((value: unknown) => typeof value === 'object' && value !== null && 'platform' in value && value.platform === platform && 'architecture' in value && value.architecture === architecture)

  if (!selected) {
    return undefined
  }

  const asset = voiceAssetRecord({ value: selected })

  const stableAsset = asset?.commit === undefined
    && asset?.fingerprint === undefined
    && asset?.artifactRun === undefined

  if (!asset || asset.version !== version || !stableAsset) {
    throw new Error('Invalid voice server asset')
  }

  return {
    ...asset,
    url: new URL(
      asset.file,
      manifestUrl,
    ).href,
  }
}
