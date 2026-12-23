import { voiceProgramFingerprint } from './voice-inputs.ts'
import { runFile } from '#core/run-process.ts'
import { readFileSync } from 'node:fs'
import { replaceFile } from '#store/storage.ts'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DATED_CANARY, datedCanaryLabel, versionName } from './version-name.ts'

export interface OthrysVersion {
  label: string
  commit?: string
  voiceProgram?: string
}

const COMMIT_LENGTH = 7
export const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const DESCRIBED = /^v(\d+)\.(\d+)\.(\d+)-(\d+)-g([0-9a-f]+)$/
const VERSION_LABEL = new RegExp(`^(?:v\\d+\\.\\d+\\.\\d+(?:-canary\\.\\d+)?|${DATED_CANARY.source.slice(
  1,
  -1,
)})$`)
const SHORT_COMMIT = /^[0-9a-f]{7,64}$/
const VERSION_FILE = 'version.json'

const git = async ({
  root,
  args,
}: {
  root: string
  args: string[]
}) => {
  const { stdout } = await runFile({
    command: 'git',
    args,
    options: { cwd: root },
    cacheMs: 0,
  })

  return stdout.trim()
}

// The release line a canary counts in: the patch after the last release tag and the first-parent merges since it.
export interface ReleaseLine {
  major: number
  minor: number
  patch: number
  merges: number
}

async function lastRelease({
  root,
  commit,
}: {
  root: string
  commit: string
}) {
  const releaseTags = (await git({
    root,
    args: [
      'tag',
      '--merged',
      commit,
    ],
  })).split('\n')
    .filter(tag => RELEASE_TAG.test(tag))

  if (!releaseTags.length) {
    return undefined
  }

  const described = DESCRIBED.exec(await git({
    root,
    args: [
      'describe',
      '--tags',
      '--long',
      '--first-parent',
      '--always',
      `--abbrev=${COMMIT_LENGTH}`,
      ...releaseTags.map(tag => `--match=${tag}`),
      commit,
    ],
  }))

  if (!described) {
    return undefined
  }

  const [
    , major,
    minor,
    patch,
    distance,
  ] = described

  return {
    tag: `v${major}.${minor}.${patch}`,
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    distance: Number(distance),
  }
}

export async function releaseLine({
  root,
  commit,
}: {
  root: string
  commit: string
}): Promise<ReleaseLine> {
  const release = await lastRelease({
    root,
    commit,
  })
  const merges = Number(await git({
    root,
    args: release ? [
      'rev-list',
      '--count',
      '--first-parent',
      '--merges',
      `refs/tags/${release.tag}..${commit}`,
    ] : [
      'rev-list',
      '--count',
      '--first-parent',
      commit,
    ],
  }))

  return release ? {
    major: release.major,
    minor: release.minor,
    patch: release.patch + 1,
    merges,
  } : {
    major: 0,
    minor: 0,
    patch: 1,
    merges,
  }
}

// Rebuilds of a commit agree on its name, because it comes from the commit's own time and its ancestors.
async function canaryLabel({
  root,
  commit,
}: {
  root: string
  commit: string
}) {
  const seconds = Number(await git({
    root,
    args: [
      'log',
      '-1',
      '--format=%ct',
      commit,
    ],
  }))
  const minuteStart = seconds - seconds % 60
  const sameMinute = Number(await git({
    root,
    args: [
      'rev-list',
      '--count',
      '--first-parent',
      `--max-age=${minuteStart}`,
      commit,
    ],
  }))

  return datedCanaryLabel({
    at: new Date(seconds * 1000),
    commit: sameMinute > 1 ? commit : undefined,
  })
}

export async function gitVersion({ root }: { root: string }): Promise<OthrysVersion | undefined> {
  try {
    const checkoutPrefix = await git({
      root,
      args: [
        'rev-parse',
        '--show-prefix',
      ],
    })

    if (checkoutPrefix) {
      return undefined
    }

    const commit = await git({
      root,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })

    const release = await lastRelease({
      root,
      commit,
    })

    return {
      label: release?.distance === 0 ? release.tag : await canaryLabel({
        root,
        commit,
      }),
      commit,
    }
  } catch {
    return undefined
  }
}

export async function buildVersion({ root }: { root: string }): Promise<OthrysVersion> {
  const version = await gitVersion({ root }) ?? packageVersion()

  if (!version.commit) {
    return version
  }

  const voiceProgram = await voiceProgramFingerprint({
    root,
    commit: version.commit,
  })

  return voiceProgram ? {
    ...version,
    voiceProgram,
  } : version
}

export const writeBuildVersion = ({
  out,
  version,
}: {
  out: string
  version: OthrysVersion
}) => replaceFile({
  path: join(
    out,
    VERSION_FILE,
  ),
  text: JSON.stringify(version),
})

const OTHRYS_ROOT = join(
  import.meta.dirname,
  '..',
  '..',
)

function packageVersion(): OthrysVersion {
  const { version } = createRequire(import.meta.url)('../../package.json') as { version: string }

  return { label: `v${version}` }
}

export function readBuildVersion({ out }: { out: string }): OthrysVersion | undefined {
  let saved: unknown

  try {
    saved = JSON.parse(readFileSync(
      join(
        out,
        VERSION_FILE,
      ),
      'utf8',
    ))
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }

  if (!saved || typeof saved !== 'object' || !('label' in saved)) {
    return undefined
  }

  const { label } = saved
  const commit = 'commit' in saved ? saved.commit : undefined
  const voiceProgram = 'voiceProgram' in saved ? saved.voiceProgram : undefined

  if (typeof label !== 'string' || !VERSION_LABEL.test(label)) {
    return undefined
  }

  if (commit !== undefined && (typeof commit !== 'string' || !SHORT_COMMIT.test(commit))) {
    return undefined
  }

  if (voiceProgram !== undefined && (typeof voiceProgram !== 'string' || !/^[a-f0-9]{64}$/.test(voiceProgram))) {
    return undefined
  }

  const version: OthrysVersion = {
    label,
    commit,
  }

  if (voiceProgram !== undefined) {
    version.voiceProgram = voiceProgram
  }

  return version
}

const versionFolder = join(
  import.meta.dirname,
  '..',
)

async function installedBuildVersion(): Promise<OthrysVersion> {
  const saved = readBuildVersion({ out: versionFolder })

  if (!saved) {
    return packageVersion()
  }

  if (!saved.commit || saved.commit.length >= 40) {
    return saved
  }

  let commit: string

  try {
    const matchingObjects = await git({
      root: OTHRYS_ROOT,
      args: [
        'rev-parse',
        `--disambiguate=${saved.commit}`,
      ],
    })

    if (!matchingObjects || matchingObjects.includes('\n')) {
      return saved
    }

    commit = await git({
      root: OTHRYS_ROOT,
      args: [
        'rev-parse',
        '--verify',
        `${matchingObjects}^{commit}`,
      ],
    })

    if (commit !== matchingObjects) {
      return saved
    }
  } catch {
    return saved
  }

  const recovered = {
    ...saved,
    commit,
  }

  try {
    writeBuildVersion({
      out: versionFolder,
      version: recovered,
    })
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException

    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') {
      throw error
    }
  }

  return recovered
}

export const runningVersion = import.meta.url.endsWith('.ts')
  ? await buildVersion({ root: OTHRYS_ROOT })
  : await installedBuildVersion()

export function installedVersion(): string {
  const {
    label,
    commit,
  } = runningVersion

  return commit ? `${label}+${commit.slice(
    0,
    COMMIT_LENGTH,
  )}` : label
}

// What `othrys --version` prints: a dated canary's local time first, then the exact version.
export function shownVersion(): string {
  const exact = installedVersion()
  const name = versionName({ label: runningVersion.label })

  return name === runningVersion.label ? exact : `${name} (${exact})`
}
