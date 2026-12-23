import { fakeGithubTools } from './setup/github.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { parse } from 'yaml'
import { startOthrys, until, type Othrys, type Titan } from './setup/othrys.ts'
import { runUpgrade } from '#upgrade/runner.ts'
import { activeBuildDirectory } from '#upgrade/pending.ts'
import { RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'
import { building, git, upgradeFolder } from './setup/upgrade.ts'

const root = join(
  process.env.TMPDIR!,
  'upgrade-artifacts',
)
const assets = join(
  root,
  'assets',
)
const contents = join(
  root,
  'contents',
)
const configFile = join(
  root,
  'github.json',
)
const calls = join(
  root,
  'calls.jsonl',
)
let othrys: Othrys
let titan: Titan
let folder: ReturnType<typeof upgradeFolder>
let commit: string
let releaseTurn: () => void

beforeAll(async () => {
  mkdirSync(root)
  mkdirSync(assets)
  mkdirSync(
    join(
      contents,
      'dist/cli',
    ),
    { recursive: true },
  )
  mkdirSync(
    join(
      contents,
      'dist/ui',
    ),
    { recursive: true },
  )
  folder = upgradeFolder({ root })
  othrys = await startOthrys({
    upgradeRoot: folder.install,
    restart: () => {},
  })
})

const configure = ({ changes = {} }: { changes?: Record<string, unknown> } = {}) => writeFileSync(
  configFile,
  JSON.stringify({
    commit,
    assets,
    calls,
    ...changes,
  }),
)

const archive = ({
  manifestCommit = commit,
  embeddedCommit = commit,
  label = 'v0.3.1-canary.1',
  checksum = true,
  runtimeLayout = RUNTIME_LAYOUT,
}: {
  manifestCommit?: string
  embeddedCommit?: string
  label?: string
  checksum?: boolean
  runtimeLayout?: string | null
} = {}) => {
  writeFileSync(
    join(
      contents,
      'dist/cli/othrys.js',
    ),
    'console.log("prebuilt")\n',
  )
  writeFileSync(
    join(
      contents,
      'dist/ui/index.html',
    ),
    '<h1>Prebuilt UI</h1>',
  )
  writeFileSync(
    join(
      contents,
      'dist/version.json',
    ),
    JSON.stringify({
      label,
      commit: embeddedCommit,
    }),
  )
  const path = join(
    assets,
    'othrys-server.tar.gz',
  )
  writeFileSync(
    join(
      contents,
      'dist/runtime-layout',
    ),
    RUNTIME_LAYOUT,
  )
  execFileSync(
    'tar',
    [
      '-czf',
      path,
      '-C',
      contents,
      'dist',
    ],
  )
  const sha256 = checksum ? createHash('sha256').update(readFileSync(path))
    .digest('hex') : '0'.repeat(64)
  writeFileSync(
    join(
      assets,
      'othrys-server.json',
    ),
    JSON.stringify({
      commit: manifestCommit,
      runtimeLayout: runtimeLayout ?? undefined,
      sha256,
    }),
  )
}

beforeEach(async () => {
  vi.restoreAllMocks()
  folder.reset()
  writeFileSync(
    join(
      folder.install,
      'dist/ui/index.html',
    ),
    '<h1>Old UI</h1>',
  )
  titan = await othrys.titan()
  const turn = othrys.claude.plan({
    titan: titan.id,
    text: 'stay active',
    reply: 'Finished.',
    hold: true,
  })
  await titan.chat({ text: 'stay active' })
  releaseTurn = turn.release
  writeFileSync(
    calls,
    '',
  )
  commit = folder.publish({
    files: {
      'build.sh': building({ version: 'local' }),
      'package.json': JSON.stringify({ type: 'module' }),
    },
    message: 'target upgrade',
  })
  Object.assign(
    process.env,
    fakeGithubTools({ ghAxi: 'upgrade-gh-axi.mjs' }),
  )
  process.env.OTHRYS_FAKE_UPGRADE_ARTIFACT = configFile
  configure()
  archive()
  await titan.owner({
    args: [
      'settings',
      'set',
      '--json',
      JSON.stringify({ upgradeChannel: 'canary' }),
    ],
  })
})

const restartPrepared = async () => {
  releaseTurn()
  await until({
    what: 'the prepared upgrade to leave its idle wait',
    check: () => othrys.home().scopes[titan.id]?.state.upgrades?.at(-1)?.state !== 'waiting',
  })
  await othrys.restart()
}

afterEach(restartPrepared)

test.each([
  { runtimeLayout: null },
  { runtimeLayout: 'future' },
])(
  'an artifact with runtime layout $runtimeLayout falls back to an isolated build',
  async ({ runtimeLayout }) => {
    archive({ runtimeLayout })
    const operation = await upgrade({ state: 'waiting' })
    expect(operation.reasons?.join('\n')).toContain('no compatible runtime layout')
    expect(folder.built()).toBe('local')
    await restartPrepared()
    expect(activeUi()).toContain('local')
  },
)

const activeUi = () => {
  const directory = activeBuildDirectory({ root: folder.install })

  if (!directory) {
    throw new Error('The upgrade did not activate a runtime.')
  }

  return readFileSync(
    join(
      directory,
      'ui/index.html',
    ),
    'utf8',
  )
}

const upgrade = async ({ state }: { state: string }) => {
  const before = othrys.home().scopes[titan.id]?.state.upgrades?.length ?? 0
  await titan.owner({
    args: [
      'titan',
      'upgrade',
    ],
  })

  const result = await until({
    what: 'the artifact upgrade to finish preparing',
    check: () => {
      const operations = othrys.home().scopes[titan.id]?.state.upgrades ?? []
      const latest = operations.at(-1)

      const terminal = latest && [
        'waiting',
        'restarting',
        'failed',
        'refused',
        'current',
        'stopped',
      ].includes(latest.state)

      return operations.length > before && terminal ? latest : undefined
    },
  })
  expect(result.state).toBe(state)

  return result
}

test.each([
  { label: 'v0.3.1-canary.1' },
  { label: 'canary-2026-12-22-2109' },
  { label: 'canary-2026-12-22-2109-abc1234' },
])(
  'a verified canary build labelled $label replaces the CLI and UI without running the local build',
  async ({ label }) => {
    archive({ label })
    const successfulPush = {
      head_sha: commit,
      head_branch: 'main',
      event: 'push',
      path: '.github/workflows/build.yml',
      conclusion: 'success',
    }
    configure({
      changes: {
        expiredRunId: 122,
        runs: [
          {
            ...successfulPush,
            id: 122,
          },
          {
            ...successfulPush,
            id: 123,
          },
        ],
      },
    })
    const operation = await upgrade({ state: 'waiting' })
    expect(folder.head()).toBe(commit)
    expect(folder.built()).toBe('one')
    expect(readFileSync(
      join(
        folder.install,
        'dist/ui/index.html',
      ),
      'utf8',
    )).toContain('Old UI')
    await restartPrepared()
    expect(activeUi()).toContain('Prebuilt UI')

    expect(operation.reasons?.join('\n')).toContain('verified CI build')
  },
)

test.each([
  {
    name: 'an absent CLI',
    settings: {},
    missing: true,
    reason: 'GitHub CLI',
  },
  {
    name: 'a logged-out CLI',
    settings: { error: 'AUTH_REQUIRED' },
    reason: 'GitHub login',
  },
  {
    name: 'an expired GitHub token',
    settings: {
      error: 'UNKNOWN',
      message: 'gh: Bad credentials (HTTP 401)',
    },
    reason: 'GitHub login',
  },
  {
    name: 'authentication lost while listing artifacts',
    settings: { listError: 'AUTH_REQUIRED' },
    reason: 'GitHub login',
  },
  {
    name: 'authentication lost while downloading an artifact',
    settings: {
      downloadError: 'UNKNOWN',
      message: 'gh: Bad credentials (HTTP 401)',
    },
    reason: 'GitHub login',
  },
  {
    name: 'an artifact that expires between listing and download',
    settings: {
      downloadError: 'UNKNOWN',
      message: 'gh: artifact has expired (HTTP 410)',
    },
    reason: 'expired',
  },
  {
    name: 'an expired artifact',
    settings: { expired: true },
    reason: 'expired',
  },
  {
    name: 'a missing artifact',
    settings: { runs: [] },
    reason: 'No CI build',
  },
  {
    name: 'a main-push run for another commit',
    settings: {
      runs: [
        {
          id: 123,
          head_sha: 'wrong',
          head_branch: 'main',
          event: 'push',
          path: '.github/workflows/build.yml',
          conclusion: 'success',
        },
      ],
    },
    reason: 'No CI build',
  },
  {
    name: 'a pull-request run for the target commit',
    settings: {
      runs: [
        {
          id: 123,
          head_branch: 'main',
          event: 'pull_request',
          path: '.github/workflows/build.yml',
          conclusion: 'success',
        },
      ],
    },
    reason: 'No CI build',
  },
  {
    name: 'an unrelated workflow run',
    settings: {
      runs: [
        {
          id: 123,
          head_branch: 'main',
          event: 'push',
          path: '.github/workflows/tests.yml',
          conclusion: 'success',
        },
      ],
    },
    reason: 'No CI build',
  },
])(
  '$name falls back to a local build and explains why',
  async ({
    settings,
    missing,
    reason,
  }) => {
    const changes = 'runs' in settings && settings.runs ? {
      runs: settings.runs.map(run => ({
        head_sha: commit,
        ...run,
      })),
    } : settings
    configure({ changes })

    if (missing) {
      process.env.OTHRYS_GH_AXI = join(
        root,
        'missing-gh-axi',
      )
      process.env.OTHRYS_GH = process.env.OTHRYS_GH_AXI
    }

    const operation = await upgrade({ state: 'waiting' })
    expect(folder.built()).toBe('local')
    expect(readFileSync(
      join(
        folder.install,
        'dist/ui/index.html',
      ),
      'utf8',
    )).toContain('Old UI')
    await restartPrepared()
    expect(activeUi()).toContain('local')
    expect(operation.reasons?.join('\n')).toContain(reason)
  },
)

test.each([
  { failure: 'checksum' },
  { failure: 'commit' },
  { failure: 'embedded commit' },
  { failure: 'download' },
])(
  'a $failure failure preserves the previous working build and checkout',
  async ({ failure }) => {
    if (failure === 'checksum') {
      archive({ checksum: false })
    }

    if (failure === 'commit') {
      archive({ manifestCommit: 'a'.repeat(40) })
    }

    if (failure === 'embedded commit') {
      archive({ embeddedCommit: 'a'.repeat(40) })
    }

    if (failure === 'download') {
      configure({ changes: { downloadError: true } })
    }

    const operation = await upgrade({ state: 'failed' })
    expect(operation.error).toContain(failure === 'embedded commit' ? 'version does not match' : failure)
    expect(operation).toMatchObject({
      failed: 'build',
      rolledBack: true,
    })
    expect(folder.head()).toBe(folder.first)
    expect(folder.built()).toBe('one')
    expect(readFileSync(
      join(
        folder.install,
        'dist/ui/index.html',
      ),
      'utf8',
    )).toContain('Old UI')
  },
)

test(
  'stable downloads public release assets without invoking the GitHub CLI',
  async () => {
    folder.release({
      tag: 'v0.3.1',
      commit,
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ upgradeChannel: 'stable' }),
      ],
    })
    const originalFetch = globalThis.fetch
    const downloaded: string[] = []

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const fetchAssets: typeof fetch = async (
      input,
      init,
    ) => {
      const url = String(input)

      if (!url.startsWith('https://github.com/leonardourci/othrys/releases/download/v0.3.1/')) {
        return originalFetch(
          input,
          init,
        )
      }

      downloaded.push(url)

      return new Response(readFileSync(join(
        assets,
        url.split('/').at(-1)!.replace(
          '-v0.3.1',
          '',
        ),
      )))
    }

    vi.spyOn(
      globalThis,
      'fetch',
    ).mockImplementation(fetchAssets)
    const operation = await upgrade({ state: 'waiting' })
    expect(folder.built()).toBe('one')
    expect(operation.reasons?.join('\n')).toContain('verified CI build')
    expect(downloaded).toHaveLength(2)
    expect(readFileSync(
      calls,
      'utf8',
    )).toBe('')
  },
)

test(
  'stable keeps the selected origin release through an interrupted preparation',
  async () => {
    folder.release({
      tag: 'v0.3.0',
      commit,
    })
    folder.release({
      tag: 'v0.3.1',
      commit,
      annotated: true,
    })
    git({
      cwd: folder.install,
      args: [
        'fetch',
        '--no-tags',
        'origin',
        'main',
      ],
    })
    git({
      cwd: folder.install,
      args: [
        'tag',
        'v0.1.0',
        commit,
      ],
    })
    const attempt = join(
      folder.install,
      '.git/othrys-upgrade-from',
    )
    const downloaded: string[] = []
    const originalFetch = globalThis.fetch

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const fetchAssets: typeof fetch = async (
      input,
      init,
    ) => {
      const url = String(input)

      if (!url.startsWith('https://github.com/leonardourci/othrys/releases/download/')) {
        return originalFetch(
          input,
          init,
        )
      }

      downloaded.push(url)

      return new Response(readFileSync(join(
        assets,
        url.split('/').at(-1)!.replace(
          '-v0.3.1',
          '',
        ),
      )))
    }

    vi.spyOn(
      globalThis,
      'fetch',
    ).mockImplementation(fetchAssets)
    let interruptedRecord = ''
    const first = await runUpgrade({
      root: folder.install,
      channel: 'stable',
      progress: ({ steps }) => {
        if (steps.at(-1)?.step === 'install' && steps.at(-1)?.state === 'running') {
          interruptedRecord = readFileSync(
            attempt,
            'utf8',
          )
        }
      },
    })
    expect(first.state).toBe('upgraded')

    folder.release({
      tag: 'v0.3.2',
      commit,
    })
    writeFileSync(
      attempt,
      interruptedRecord,
    )
    const recovered = await runUpgrade({
      root: folder.install,
      channel: 'stable',
    })
    expect(recovered.state).toBe('upgraded')
    const release = 'https://github.com/leonardourci/othrys/releases/download/v0.3.1/'
    expect(downloaded).toEqual([
      `${release}othrys-server-v0.3.1.json`,
      `${release}othrys-server-v0.3.1.tar.gz`,
      `${release}othrys-server-v0.3.1.json`,
      `${release}othrys-server-v0.3.1.tar.gz`,
    ])
  },
)

test(
  'the workflow skips an older stable target and requires the publisher on main',
  () => {
    const workflow = parse(readFileSync(
      join(
        import.meta.dirname,
        '../.github/workflows/build.yml',
      ),
      'utf8',
    )) as {
      jobs: {
        build: {
          steps: {
            id?: string
            run?: string
          }[]
        }
      }
    }
    const guard = workflow.jobs.build.steps.find(step => step.id === 'publisher')!.run!
    const target = join(
      root,
      'publisher-target',
    )
    mkdirSync(target)
    const output = join(
      target,
      'output',
    )
    const summary = join(
      target,
      'summary',
    )
    const run = ({ stable }: { stable: boolean }) => execFileSync(
      '/bin/bash',
      [
        '-e',
        '-c',
        guard,
      ],
      {
        cwd: target,
        env: {
          ...process.env,
          STABLE: String(stable),
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: summary,
        },
        stdio: 'pipe',
      },
    )

    writeFileSync(
      output,
      '',
    )
    run({ stable: true })
    expect(readFileSync(
      output,
      'utf8',
    )).toBe('')
    expect(readFileSync(
      summary,
      'utf8',
    )).toContain('Server assets skipped')
    expect(() => run({ stable: false })).toThrow('missing scripts/build/package-artifact.ts')

    mkdirSync(
      join(
        target,
        'scripts/build',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        target,
        'scripts/build/package-artifact.ts',
      ),
      '',
    )
    run({ stable: true })
    expect(readFileSync(
      output,
      'utf8',
    )).toBe('available=true\n')
  },
)

test.each([
  { stable: false },
  { stable: true },
])(
  'CI packages a full-commit checksum manifest (stable: $stable)',
  ({ stable }) => {
    const author = folder.authorCheckout
    cpSync(
      join(
        contents,
        'dist',
      ),
      join(
        author,
        'dist',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        author,
        'package.json',
      ),
      JSON.stringify({ version: '0.3.1' }),
    )
    writeFileSync(
      join(
        author,
        'dist/version.json',
      ),
      JSON.stringify({
        label: 'v0.3.1-canary.1',
        commit,
        voiceProgram: 'f'.repeat(64),
      }),
    )
    const native = join(
      author,
      'dist/voice-server',
    )
    mkdirSync(
      native,
      { recursive: true },
    )
    writeFileSync(
      join(
        native,
        'othrys-voice-server',
      ),
      'foreign platform executable',
    )
    git({
      cwd: author,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Checkout moved ahead',
      ],
    })
    execFileSync(
      process.execPath,
      [
        '--conditions=source',
        join(
          import.meta.dirname,
          '../scripts/build/package-artifact.ts',
        ),
        ...stable ? ['--stable'] : [],
      ],
      { cwd: author },
    )
    const name = stable ? 'othrys-server-v0.3.1' : 'othrys-server'
    const manifest = JSON.parse(readFileSync(
      join(
        author,
        'server-build',
        `${name}.json`,
      ),
      'utf8',
    ))
    const bytes = readFileSync(join(
      author,
      'server-build',
      `${name}.tar.gz`,
    ))
    expect(manifest).toEqual({
      commit,
      runtimeLayout: RUNTIME_LAYOUT,
      sha256: createHash('sha256').update(bytes)
        .digest('hex'),
    })
    const unpacked = join(
      root,
      `unpacked-${stable}`,
    )
    mkdirSync(unpacked)
    execFileSync(
      'tar',
      [
        '-xzf',
        join(
          author,
          'server-build',
          `${name}.tar.gz`,
        ),
        '-C',
        unpacked,
      ],
    )
    expect(readFileSync(
      join(
        unpacked,
        'dist/ui/index.html',
      ),
      'utf8',
    )).toContain('Prebuilt UI')
    expect(existsSync(join(
      unpacked,
      'dist/voice-server',
    ))).toBe(false)
    const version = JSON.parse(readFileSync(
      join(
        unpacked,
        'dist/version.json',
      ),
      'utf8',
    ))
    expect(version.voiceProgram).toBe('f'.repeat(64))
    expect(version.commit).toBe(commit)
    expect(version.label).toBe(stable ? 'v0.3.1' : 'v0.3.1-canary.1')
  },
)

test(
  'a linked file in an otherwise verified archive cannot escape staging',
  async () => {
    const link = join(
      contents,
      'dist/ui/linked',
    )
    symlinkSync(
      root,
      link,
    )
    onTestFinished(() => rmSync(link))
    archive()
    const operation = await upgrade({ state: 'failed' })
    expect(operation.error).toContain('link or special file')
    expect(folder.head()).toBe(folder.first)
    expect(readFileSync(
      join(
        folder.install,
        'dist/ui/index.html',
      ),
      'utf8',
    )).toContain('Old UI')
  },
)

test.each([
  {
    status: 404,
    state: 'waiting',
  },
  {
    status: 500,
    state: 'failed',
  },
])(
  'stable handles HTTP $status without GitHub authentication',
  async ({
    status,
    state,
  }) => {
    folder.release({
      tag: 'v0.3.1',
      commit,
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ upgradeChannel: 'stable' }),
      ],
    })
    const originalFetch = globalThis.fetch

    // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
    const fetchFailedAssets: typeof fetch = async (
      input,
      init,
    ) => {
      if (String(input).startsWith('https://github.com/leonardourci/othrys/releases/download/')) {
        return new Response(
          null,
          { status },
        )
      }

      return originalFetch(
        input,
        init,
      )
    }

    vi.spyOn(
      globalThis,
      'fetch',
    ).mockImplementation(fetchFailedAssets)
    const operation = await upgrade({ state })
    expect(readFileSync(
      calls,
      'utf8',
    )).toBe('')

    if (status === 404) {
      expect(folder.built()).toBe('local')
      expect(operation.reasons?.join(' ')).toContain('No prebuilt server')
    } else {
      expect(folder.head()).toBe(folder.first)
      expect(operation.error).toContain('HTTP 500')
    }
  },
)
