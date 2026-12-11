import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runFile } from '#core/run-process.ts'
import { ghAxi, ghAxiErrorCode, githubApi } from '#integrations/github/pull-request.ts'
import { readBuildVersion } from '#cli/version.ts'
import { installBuild } from './staged-build.ts'
import { pendingBuild } from './pending.ts'
import type { UpgradeChannel } from './model.ts'

export const buildArtifactFiles = ({ tag }: { tag?: string } = {}) => {
  const name = tag ? `othrys-server-${tag}` : 'othrys-server'

  return {
    manifest: `${name}.json`,
    archive: `${name}.tar.gz`,
  }
}

const REPOSITORY = 'leonardourci/othrys'
const DOWNLOAD_MS = 60_000
const WORKFLOW_PATH = '.github/workflows/build.yml'
const SHA256 = /^[a-f0-9]{64}$/

interface WorkflowRun {
  id: number
  head_sha: string
  head_branch: string
  event: string
  path: string
  conclusion: string
}

const command = ({
  command,
  args,
  signal,
}: {
  command: string
  args: string[]
  signal?: AbortSignal
}) => runFile({
  command,
  args,
  options: {
    timeout: DOWNLOAD_MS,
    signal,
    maxBuffer: 64 * 1024 * 1024,
  },
})

async function downloadCanary({
  directory,
  commit,
  signal,
}: {
  directory: string
  commit: string
  signal?: AbortSignal
}): Promise<string | undefined> {
  let runs: WorkflowRun[]

  try {
    const response = await githubApi({ args: [`/repos/${REPOSITORY}/actions/workflows/build.yml/runs?head_sha=${commit}&branch=main&event=push&status=success&per_page=100`] }) as { workflow_runs: WorkflowRun[] }
    runs = response.workflow_runs
  } catch (error) {
    signal?.throwIfAborted()
    const code = ghAxiErrorCode({ error })
    const failed = error as {
      stdout?: string
      stderr?: string
    }
    const unauthorized = `${failed.stdout ?? ''}\n${failed.stderr ?? ''}`.includes('HTTP 401')

    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || code === 'GH_NOT_INSTALLED') {
      return 'GitHub CLI is unavailable.'
    }

    if (code === 'AUTH_REQUIRED' || unauthorized) {
      return 'GitHub login is unavailable.'
    }

    if (code === 'NOT_FOUND') {
      return 'No CI build workflow is available.'
    }

    throw error
  }

  let expired = false

  for (const run of runs) {
    signal?.throwIfAborted()
    const trusted = run.head_sha === commit && run.head_branch === 'main' && run.event === 'push' && run.path === WORKFLOW_PATH && run.conclusion === 'success'

    if (!trusted) {
      continue
    }

    const name = `othrys-build-${commit}`
    const response = await githubApi({ args: [`/repos/${REPOSITORY}/actions/runs/${run.id}/artifacts`] }) as {
      artifacts: {
        name: string
        expired: boolean
      }[]
    }
    const artifact = response.artifacts.find(artifact => artifact.name === name)

    if (!artifact) {
      continue
    }

    if (artifact.expired) {
      expired = true
      continue
    }

    await command({
      command: ghAxi(),
      args: [
        'run',
        'download',
        String(run.id),
        '--repo',
        REPOSITORY,
        '--name',
        name,
        '--dir',
        directory,
      ],
      signal,
    })

    return undefined
  }

  return expired ? 'The CI build artifact has expired.' : 'No CI build is available for this commit.'
}

async function downloadStable({
  directory,
  tag,
  signal,
}: {
  directory: string
  tag: string
  signal?: AbortSignal
}): Promise<string | undefined> {
  for (const file of Object.values(buildArtifactFiles({ tag }))) {
    const response = await fetch(
      `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}/${file}`,
      {
        signal: AbortSignal.any([
          AbortSignal.timeout(DOWNLOAD_MS),
          ...signal ? [signal] : [],
        ]),
      },
    )

    if (response.status === 404) {
      return 'No prebuilt server is available on this release.'
    }

    if (!response.ok) {
      throw new Error(`Could not download ${file}: HTTP ${response.status}`)
    }

    await writeFile(
      join(
        directory,
        file,
      ),
      Buffer.from(await response.arrayBuffer()),
    )
  }

  return undefined
}

async function verifyAndInstall({
  directory,
  root,
  commit,
  tag,
  signal,
}: {
  directory: string
  root: string
  commit: string
  tag?: string
  signal?: AbortSignal
}) {
  const files = buildArtifactFiles({ tag })
  const manifest = JSON.parse(await readFile(
    join(
      directory,
      files.manifest,
    ),
    'utf8',
  )) as {
    commit: string
    sha256: string
  }

  if (manifest.commit !== commit) {
    throw new Error('The prebuilt server commit does not match the upgrade target.')
  }

  if (typeof manifest.sha256 !== 'string' || !SHA256.test(manifest.sha256)) {
    throw new Error('The prebuilt server checksum is invalid.')
  }

  const archive = join(
    directory,
    files.archive,
  )
  const checksum = createHash('sha256').update(await readFile(archive))
    .digest('hex')

  if (checksum !== manifest.sha256) {
    throw new Error('The prebuilt server checksum does not match the downloaded archive.')
  }

  const { stdout: listing } = await command({
    command: 'tar',
    args: [
      '-tzf',
      archive,
    ],
    signal,
  })
  const paths = listing.trimEnd().split('\n')

  if (!paths.length || paths.some(path => !path.startsWith('dist/') || path.split('/').some(part => part === '..' || part === '.'))) {
    throw new Error('The prebuilt server archive contains an unsafe path.')
  }

  const { stdout: types } = await command({
    command: 'tar',
    args: [
      '-tvzf',
      archive,
    ],
    signal,
  })

  if (types.trimEnd().split('\n')
    .some(line => ![
      '-',
      'd',
    ].includes(line[0]))) {
    throw new Error('The prebuilt server archive contains a link or special file.')
  }

  await command({
    command: 'tar',
    args: [
      '-xzf',
      archive,
      '-C',
      directory,
      '--no-same-owner',
      '--no-same-permissions',
    ],
    signal,
  })
  const staged = join(
    directory,
    'dist',
  )
  const version = readBuildVersion({ out: staged })

  if (!version?.commit || !commit.startsWith(version.commit)) {
    throw new Error('The prebuilt server version does not match the upgrade target.')
  }

  await readFile(join(
    staged,
    'ui/index.html',
  ))
  await copyFile(
    join(
      root,
      'package.json',
    ),
    join(
      directory,
      'package.json',
    ),
  )
  await command({
    command: process.execPath,
    args: [
      join(
        staged,
        'cli/othrys.js',
      ),
      '--version',
    ],
    signal,
  })
  signal?.throwIfAborted()
  installBuild({
    root: pendingBuild({ root }),
    staged,
  })
}

export async function installPrebuilt({
  root,
  commit,
  channel,
  tag,
  signal,
}: {
  root: string
  commit: string
  channel: UpgradeChannel
  tag?: string
  signal?: AbortSignal
}): Promise<{
  installed: boolean
  reason: string
}> {
  const directory = await mkdtemp(join(
    root,
    '.othrys-download-',
  ))

  try {
    const unavailable = channel === 'stable'
      ? await downloadStable({
        directory,
        tag: tag!,
        signal,
      })
      : await downloadCanary({
        directory,
        commit,
        signal,
      })
    signal?.throwIfAborted()

    if (unavailable) {
      return {
        installed: false,
        reason: `${unavailable} Building locally.`,
      }
    }

    await verifyAndInstall({
      directory,
      root,
      commit,
      tag: channel === 'stable' ? tag : undefined,
      signal,
    })

    return {
      installed: true,
      reason: `Prepared verified CI build for ${commit}.`,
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
