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
    commits,
    commit,
  ] = described

  return {
    label: commits === '0' ? `v${major}.${minor}.${patch}` : canary({
      major,
      minor,
      patch: BigInt(patch) + 1n,
      commits,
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

export const writeBuildVersion = ({
  root,
  out,
}: {
  root: string
  out: string
}) => writeFileSync(
  join(
    out,
    VERSION_FILE,
  ),
  JSON.stringify(gitVersion({ root }) ?? packageVersion()),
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

function readRunningVersion(): OthrysVersion {
  try {
    const saved = JSON.parse(readFileSync(
      join(
        import.meta.dirname,
        '..',
        VERSION_FILE,
      ),
      'utf8',
    )) as OthrysVersion | null

    return saved ?? packageVersion()
  } catch {
    return gitVersion({ root: OTHRYS_ROOT }) ?? packageVersion()
  }
}

export const runningVersion = readRunningVersion()

export function installedVersion(): string {
  const {
    label,
    commit,
  } = runningVersion

  return commit ? `${label}+${commit}` : label
}
