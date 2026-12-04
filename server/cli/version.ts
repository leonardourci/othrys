import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export interface OthrysVersion {
  label: string
  commit?: string
}

const COMMIT_LENGTH = 7
export const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const DESCRIBED = /^v(\d+)\.(\d+)\.(\d+)-(\d+)-g([0-9a-f]+)$/
const VERSION_LABEL = /^v\d+\.\d+\.\d+(?:-canary\.\d+)?$/
const SHORT_COMMIT = /^[0-9a-f]{7,64}$/
const VERSION_FILE = 'version.json'

const git = ({
  root,
  args,
}: {
  root: string
  args: string[]
}) => execFileSync(
  'git',
  args,
  {
    cwd: root,
    encoding: 'utf8',
    stdio: [
      'ignore',
      'pipe',
      'ignore',
    ],
  },
).trim()

const canary = ({
  major,
  minor,
  patch,
  commits,
}: {
  major: string
  minor: string
  patch: bigint
  commits: string
}) => `v${major}.${minor}.${patch}-canary.${commits}`

function sinceRelease({ root }: { root: string }): OthrysVersion | undefined {
  const releaseTags = git({
    root,
    args: [
      'tag',
      '--merged',
      'HEAD',
    ],
  }).split('\n')
    .filter(tag => RELEASE_TAG.test(tag))

  if (!releaseTags.length) {
    return undefined
  }

  const described = DESCRIBED.exec(git({
    root,
    args: [
      'describe',
      '--tags',
      '--long',
      '--first-parent',
      '--always',
      `--abbrev=${COMMIT_LENGTH}`,
      ...releaseTags.map(tag => `--match=${tag}`),
      'HEAD',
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
    commit,
  ] = described

  const release = `v${major}.${minor}.${patch}`

  if (distance === '0') {
    return {
      label: release,
      commit,
    }
  }

  const merges = git({
    root,
    args: [
      'rev-list',
      '--count',
      '--first-parent',
      '--merges',
      `refs/tags/${release}..HEAD`,
    ],
  })

  return {
    label: canary({
      major,
      minor,
      patch: BigInt(patch) + 1n,
      commits: merges,
    }),
    commit,
  }
}

export function gitVersion({ root }: { root: string }): OthrysVersion | undefined {
  try {
    const checkoutPrefix = git({
      root,
      args: [
        'rev-parse',
        '--show-prefix',
      ],
    })

    if (checkoutPrefix) {
      return undefined
    }

    return sinceRelease({ root }) ?? {
      label: canary({
        major: '0',
        minor: '0',
        patch: 1n,
        commits: git({
          root,
          args: [
            'rev-list',
            '--count',
            '--first-parent',
            'HEAD',
          ],
        }),
      }),
      commit: git({
        root,
        args: [
          'rev-parse',
          `--short=${COMMIT_LENGTH}`,
          'HEAD',
        ],
      }),
    }
  } catch {
    return undefined
  }
}

export const buildVersion = ({ root }: { root: string }) => gitVersion({ root }) ?? packageVersion()

export const writeBuildVersion = ({
  out,
  version,
}: {
  out: string
  version: OthrysVersion
}) => writeFileSync(
  join(
    out,
    VERSION_FILE,
  ),
  JSON.stringify(version),
)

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

  if (typeof label !== 'string' || !VERSION_LABEL.test(label)) {
    return undefined
  }

  if (commit !== undefined && (typeof commit !== 'string' || !SHORT_COMMIT.test(commit))) {
    return undefined
  }

  return {
    label,
    commit,
  }
}

const versionFolder = join(
  import.meta.dirname,
  '..',
)
export const runningVersion = import.meta.url.endsWith('.ts')
  ? buildVersion({ root: OTHRYS_ROOT })
  : readBuildVersion({ out: versionFolder }) ?? packageVersion()

export function installedVersion(): string {
  const {
    label,
    commit,
  } = runningVersion

  return commit ? `${label}+${commit}` : label
}
