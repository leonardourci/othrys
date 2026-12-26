import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runFile } from '#app/run-process.ts'
import { gh, githubErrorCode, githubApi } from '#github/api.ts'
import { readBuildVersion } from '#cli/version.ts'
import { installBuild } from './staged-build.ts'
import type { UpgradeChannel } from './model.ts'

export const RUNTIME_LAYOUT = 'flat-v1'

export const buildArtifactFiles = ({ tag }: { tag?: string } = {}) => {
  const name = tag ? `othrys-server-${tag}` : 'othrys-server'

  return {
    manifest: `${name}.json`,
    archive: `${name}.tar.gz`,
  }
}

const REPOSITORY = 'leonardourci/othrys'
const DOWNLOAD_MS = 5 * 60_000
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
  try {
    return await fetchCanary({
      directory,
      commit,
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    const code = githubErrorCode({ error })
    const failed = error as {
      stdout?: string
      stderr?: string
    }
    const output = `${failed.stdout ?? ''}\n${failed.stderr ?? ''}`

    if (code === 'GH_NOT_INSTALLED') {
      return 'GitHub CLI is unavailable.'
    }

    if (code === 'AUTH_REQUIRED' || /\bHTTP 401\b/.test(output)) {
      return 'GitHub login is unavailable.'
    }

    throw error
  }
}

async function readOrUndefined<Reply>({
  path,
  signal,
}: {
  path: string
  signal?: AbortSignal
}): Promise<Reply | undefined> {
  try {
    return await githubApi({ args: [`/repos/${REPOSITORY}/actions/${path}`] }) as Reply
  } catch (error) {
    signal?.throwIfAborted()

    if (githubErrorCode({ error }) === 'NOT_FOUND') {
      return undefined
    }

    throw error
  }
}

async function findCanaryRun({
  commit,
  name,
  signal,
}: {
  commit: string
  name: string
  signal?: AbortSignal
}): Promise<{ run: number } | { unavailable: string }> {
  const found = await readOrUndefined<{ workflow_runs: WorkflowRun[] }>({
    path: `workflows/build.yml/runs?head_sha=${commit}&branch=main&event=push&status=success&per_page=100`,
    signal,
  })

  if (!found) {
    return { unavailable: 'No CI build workflow is available.' }
  }

  let expired = false

  for (const run of found.workflow_runs) {
    signal?.throwIfAborted()
    const trusted = run.head_sha === commit && run.head_branch === 'main' && run.event === 'push' && run.path === '.github/workflows/build.yml' && run.conclusion === 'success'

    if (!trusted) {
      continue
    }

    const reply = await readOrUndefined<{
      artifacts: {
        name: string
        expired: boolean
      }[]
    }>({
      path: `runs/${run.id}/artifacts`,
      signal,
    })
    const artifact = reply?.artifacts.find(candidate => candidate.name === name)

    if (artifact && !artifact.expired) {
      return { run: run.id }
    }

    expired ||= artifact?.expired ?? false
  }

  return { unavailable: expired ? 'The CI build artifact has expired.' : 'No CI build is available for this commit.' }
}

async function fetchCanary({
  directory,
  commit,
  signal,
}: {
  directory: string
  commit: string
  signal?: AbortSignal
}): Promise<string | undefined> {
  const name = `othrys-build-${commit}`
  const found = await findCanaryRun({
    commit,
    name,
    signal,
  })

  if ('unavailable' in found) {
    return found.unavailable
  }

  try {
    await command({
      command: gh(),
      args: [
        'run',
        'download',
        String(found.run),
        '--repo',
        REPOSITORY,
        '--name',
        name,
        '--dir',
        directory,
      ],
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    const failed = error as {
      stdout?: string
      stderr?: string
    }
    const output = `${failed.stdout ?? ''}\n${failed.stderr ?? ''}`

    if (/\bHTTP 410\b|\bartifact has expired\b/i.test(output)) {
      return 'The CI build artifact has expired.'
    }

    if (/\bno artifacts (?:found|match)\b/i.test(output)) {
      return 'No CI build is available for this commit.'
    }

    throw error
  }

  return undefined
}

// A tag alone is no release: its workflow may still refuse it, and until it has published nothing can be downloaded.
export async function isReleased({
  tag,
  signal,
}: {
  tag: string
  signal?: AbortSignal
}): Promise<boolean> {
  const response = await fetch(
    `https://github.com/${REPOSITORY}/releases/tag/${encodeURIComponent(tag)}`,
    {
      method: 'HEAD',
      signal: AbortSignal.any([
        AbortSignal.timeout(DOWNLOAD_MS),
        ...signal ? [signal] : [],
      ]),
    },
  )

  if (response.status === 404) {
    return false
  }

  if (!response.ok) {
    throw new Error(`Could not see whether ${tag} is released: HTTP ${response.status}`)
  }

  return true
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

// A build carries the voice server of every system, about 15 MB each.
async function keepOwnVoiceServer({ staged }: { staged: string }) {
  const folder = join(
    staged,
    'voice-server',
  )
  const systems = existsSync(folder) ? await readdir(folder) : []

  for (const system of systems) {
    if (system !== `${process.platform}-${process.arch}`) {
      await rm(
        join(
          folder,
          system,
        ),
        { recursive: true },
      )
    }
  }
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
    runtimeLayout?: string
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

  if (paths.some(path => !path.startsWith('dist/') || path.split('/').some(part => part === '..' || part === '.'))) {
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

  if (manifest.runtimeLayout !== RUNTIME_LAYOUT) {
    return false
  }

  const layout = await readFile(
    join(
      staged,
      'runtime-layout',
    ),
    'utf8',
  ).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  })

  if (layout !== RUNTIME_LAYOUT) {
    return false
  }

  await keepOwnVoiceServer({ staged })
  installBuild({
    root,
    staged,
  })
  await command({
    command: process.execPath,
    args: [
      join(
        root,
        'dist/cli/othrys.js',
      ),
      '--version',
    ],
    signal,
  })
  signal?.throwIfAborted()

  return true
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

    const installed = await verifyAndInstall({
      directory,
      root,
      commit,
      tag: channel === 'stable' ? tag : undefined,
      signal,
    })

    return {
      installed,
      reason: installed ? `Prepared verified CI build for ${commit}.` : 'The CI build has no compatible runtime layout. Building locally.',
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
