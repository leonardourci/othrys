import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// A leaf module: `--version` reads it before the command graph loads.

export interface OthrysVersion {
  // v0.1.0 on a release tag's commit, v0.1.1-canary.14 fourteen commits after it.
  label: string
  commit: string
}

const COMMIT_LENGTH = 7
const RELEASE_TAGS = 'v[0-9]*.[0-9]*.[0-9]*'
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
  patch: number
  commits: string
}) => `v${major}.${minor}.${patch}-canary.${commits}`

function sinceRelease({ root }: { root: string }): OthrysVersion | undefined {
  try {
    const described = DESCRIBED.exec(git({
      root,
      args: [
        'describe',
        '--tags',
        '--long',
        `--abbrev=${COMMIT_LENGTH}`,
        '--match',
        RELEASE_TAGS,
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
        patch: Number(patch) + 1,
        commits,
      }),
      commit,
    }
  } catch {
    // No release tag reachable from HEAD.
    return undefined
  }
}

// What git says this checkout is: the release on a release tag's commit, else the next patch as a canary counting the commits since that tag.
export function gitVersion({ root }: { root: string }): OthrysVersion | undefined {
  try {
    return sinceRelease({ root }) ?? {
      label: canary({
        major: '0',
        minor: '0',
        patch: 1,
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
    // Not a git checkout.
    return undefined
  }
}

// The build saves its version beside the code it built, so a checkout pulled but not yet built still reports what runs.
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
  JSON.stringify(gitVersion({ root }) ?? null),
)

const OTHRYS_ROOT = join(
  import.meta.dirname,
  '..',
  '..',
)

// The running build's version: saved by the build, or read from git when Othrys runs from source.
export function runningVersion(): OthrysVersion | undefined {
  try {
    return JSON.parse(readFileSync(
      join(
        import.meta.dirname,
        '..',
        VERSION_FILE,
      ),
      'utf8',
    )) as OthrysVersion | null ?? undefined
  } catch {
    return gitVersion({ root: OTHRYS_ROOT })
  }
}

// The label with the commit as SemVer build metadata, such as v0.1.1-canary.14+944ad43.
export function installedVersion(): string {
  const running = runningVersion()

  if (!running) {
    const { version } = createRequire(import.meta.url)('../../package.json') as { version: string }

    return `v${version}`
  }

  return `${running.label}+${running.commit}`
}
