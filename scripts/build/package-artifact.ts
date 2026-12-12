import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildArtifactFiles, RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'
import { readBuildVersion, writeBuildVersion } from '#cli/version.ts'

const root = process.cwd()
const commit = execFileSync(
  'git',
  [
    'rev-parse',
    'HEAD',
  ],
  { encoding: 'utf8' },
).trim()

let tag: string | undefined

if (process.argv.includes('--stable')) {
  const { version } = JSON.parse(readFileSync(
    join(
      root,
      'package.json',
    ),
    'utf8',
  )) as { version: string }
  tag = `v${version}`
}

const out = join(
  root,
  'dist',
)
const version = readBuildVersion({ out })

if (!version) {
  throw new Error('The server build has no version metadata.')
}

writeBuildVersion({
  out,
  version: {
    label: tag ?? version.label,
    commit,
  },
})

const directory = join(
  root,
  'server-build',
)
mkdirSync(
  directory,
  { recursive: true },
)
const files = buildArtifactFiles({ tag })
const runtimeLayout = readFileSync(
  join(
    root,
    'dist/runtime-layout',
  ),
  'utf8',
)

if (runtimeLayout !== RUNTIME_LAYOUT) {
  throw new Error('The server build has an incompatible runtime layout.')
}

const archive = join(
  directory,
  files.archive,
)
execFileSync(
  'tar',
  [
    '-czf',
    archive,
    '--exclude=dist/voice-server',
    '-C',
    root,
    'dist',
  ],
  { stdio: 'inherit' },
)
writeFileSync(
  join(
    directory,
    files.manifest,
  ),
  JSON.stringify({
    commit,
    runtimeLayout,
    sha256: createHash('sha256').update(readFileSync(archive))
      .digest('hex'),
  }),
)

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `commit=${commit}\n`,
  )
}
