// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/upgrade, apps/web/src/upgrade
// Holds: installs the latest release, then runs its installed upgrader against the tested commit packed as the next release, to check that it takes that ready build with its hook program, restarts on it and preserves local files. It needs full git history with tags.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { parse } from 'yaml'
import { RELEASE_TAG } from '#cli/version.ts'
import { git } from '../setup/upgrade.ts'
import { until } from '../setup/until.ts'

const INSTALL_MS = 10 * 60_000
const CLAUDE_LOCAL_EXCLUDES = '**/.claude/settings.local.json\n**/.claude/worktrees/\n'
const UPGRADE_ENDED = [
  'done',
  'current',
  'failed',
  'refused',
  'stopped',
]

const source = join(
  import.meta.dirname,
  '..',
  '..',
)
const scratch = process.env.TMPDIR

if (!scratch) {
  throw new Error('The install tests need a scratch directory.')
}

const root = join(
  scratch,
  'installs',
)
const origin = join(
  root,
  'origin.git',
)
const servers: string[] = []
let head: string

beforeAll(() => {
  const bin = join(
    root,
    'bin',
  )
  mkdirSync(
    bin,
    { recursive: true },
  )
  const pnpm = process.env.OTHRYS_TEST_PNPM

  if (!pnpm) {
    throw new Error('The install tests need pnpm on the original PATH.')
  }

  writeFileSync(
    join(
      bin,
      'pnpm',
    ),
    `#!/bin/sh\nexec '${pnpm.replaceAll(
      "'",
      "'\\''",
    )}' "$@"\n`,
    { mode: 0o755 },
  )
  process.env.PATH = `${bin}:${process.env.PATH}`
  const modules = parse(readFileSync(
    join(
      source,
      'node_modules/.modules.yaml',
    ),
    'utf8',
  )) as { storeDir: string }
  process.env.pnpm_config_store_dir = modules.storeDir

  head = git({
    cwd: source,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })
  git({
    cwd: root,
    args: [
      'init',
      '-q',
      '--bare',
      '-b',
      'main',
      origin,
    ],
  })
  git({
    cwd: origin,
    args: [
      'fetch',
      '-q',
      source,
      `${head}:refs/heads/main`,
      'refs/tags/*:refs/tags/*',
    ],
  })
})

const serverInfo = ({ home }: { home: string }): {
  pid: number
  port: number
} | undefined => {
  const path = join(
    home,
    'server.json',
  )

  return existsSync(path) ? JSON.parse(readFileSync(
    path,
    'utf8',
  )) : undefined
}

const healthyServerPid = async ({ home }: { home: string }) => {
  const info = serverInfo({ home })

  if (!info) {
    return undefined
  }

  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/health`)

    return response.ok ? info.pid : undefined
  } catch {
    return undefined
  }
}

afterAll(async () => {
  for (const home of servers) {
    const pid = serverInfo({ home })?.pid

    if (pid === undefined) {
      continue
    }

    try {
      process.kill(
        pid,
        'SIGTERM',
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }

    await until({
      what: 'the scratch server to stop',
      check: async () => !await healthyServerPid({ home }),
    })
  }

  rmSync(
    root,
    {
      recursive: true,
      force: true,
    },
  )
})

async function startInstalledVersion({
  name,
  commit,
  releases,
}: {
  name: string
  commit: string
  releases: string
}) {
  const folder = join(
    root,
    name,
  )
  const home = join(
    root,
    `${name}-home`,
  )
  git({
    cwd: root,
    args: [
      'clone',
      '-q',
      origin,
      folder,
    ],
  })
  git({
    cwd: folder,
    args: [
      'reset',
      '-q',
      '--hard',
      commit,
    ],
  })

  for (const args of [
    [
      'install',
      '--frozen-lockfile',
    ],
    [
      'run',
      'build',
    ],
  ]) {
    execFileSync(
      'pnpm',
      args,
      {
        cwd: folder,
        env: {
          ...process.env,
          CI: 'true',
        },
        stdio: 'pipe',
        timeout: INSTALL_MS,
      },
    )
  }

  mkdirSync(home)
  writeFileSync(
    join(
      home,
      'settings.json',
    ),
    JSON.stringify({ global: { upgradeChannel: 'stable' } }),
  )
  writeFileSync(
    join(
      folder,
      '.git/info/exclude',
    ),
    CLAUDE_LOCAL_EXCLUDES,
  )

  const cli = join(
    folder,
    'dist/cli/othrys.js',
  )
  const env = {
    ...process.env,
    OTHRYS_HOME: home,
    OTHRYS_FAKE_RELEASES: releases,
    NODE_OPTIONS: `--import=${pathToFileURL(join(
      import.meta.dirname,
      '../setup/fixtures/releases.mjs',
    )).href}`,
  }
  const child = spawn(
    process.execPath,
    [
      cli,
      'serve',
      '--port',
      '0',
    ],
    {
      env,
      detached: true,
      stdio: 'ignore',
    },
  )
  child.unref()
  servers.push(home)
  let pid: number

  try {
    pid = await until({
      what: 'the installed server to answer',
      check: () => healthyServerPid({ home }),
    })
  } catch (error) {
    child.kill()
    throw error
  }

  return {
    folder,
    home,
    pid,
    upgrade: () => execFileSync(
      process.execPath,
      [
        cli,
        'titan',
        'upgrade',
        '--titan',
        'default',
      ],
      {
        env,
        stdio: 'pipe',
        timeout: INSTALL_MS,
      },
    ),
  }
}

const waitForUpgradeResult = ({ home }: { home: string }) => until({
  what: `the upgrade to end ${UPGRADE_ENDED.join(' or ')}`,
  timeoutMs: INSTALL_MS,
  check: () => {
    const log = join(
      home,
      'titans/default/titan.log',
    )
    const last = readFileSync(
      log,
      'utf8',
    ).split('\n')
      .findLast(line => line.includes('"type":"othrys.upgrade"'))

    if (!last) {
      return undefined
    }

    const operation = JSON.parse(last).event.data as {
      state: string
      error?: string
      rolledBack?: boolean
    }

    return UPGRADE_ENDED.includes(operation.state) ? operation : undefined
  },
})

const writeLocal = ({
  folder,
  files,
}: {
  folder: string
  files: string[]
}) => {
  for (const file of files) {
    const path = join(
      folder,
      file,
    )
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      `local ${file}`,
    )
  }
}

const readLocalFileOrLegacyStash = ({
  folder,
  file,
}: {
  folder: string
  file: string
}) => {
  const path = join(
    folder,
    file,
  )

  if (existsSync(path)) {
    return readFileSync(
      path,
      'utf8',
    )
  }

  return git({
    cwd: folder,
    args: [
      'show',
      `refs/stash^3:${file}`,
    ],
  })
}

const latestRelease = () => {
  const release = git({
    cwd: origin,
    args: [
      'tag',
      '--list',
      'v*',
      '--merged',
      'main',
      '--sort=-v:refname',
    ],
  }).split('\n')
    .find(tag => RELEASE_TAG.test(tag))

  if (!release) {
    throw new Error('The install tests need a release tag in the tested commit’s history.')
  }

  return release
}

const publishNextRelease = (): string => {
  const version = '99.0.0'
  const folder = join(
    root,
    'next-release',
  )
  const versionFile = join(
    folder,
    'dist/version.json',
  )
  cpSync(
    join(
      source,
      'dist',
    ),
    join(
      folder,
      'dist',
    ),
    { recursive: true },
  )
  writeFileSync(
    join(
      folder,
      'package.json',
    ),
    JSON.stringify({ version }),
  )
  writeFileSync(
    versionFile,
    JSON.stringify({
      ...JSON.parse(readFileSync(
        versionFile,
        'utf8',
      )),
      commit: head,
    }),
  )
  execFileSync(
    process.execPath,
    [
      '--conditions=source',
      join(
        source,
        'scripts/build/package-artifact.ts',
      ),
      '--stable',
    ],
    {
      cwd: folder,
      env: {
        ...process.env,
        GITHUB_OUTPUT: '',
      },
      stdio: 'pipe',
    },
  )
  git({
    cwd: origin,
    args: [
      'tag',
      `v${version}`,
      head,
    ],
  })

  return join(
    folder,
    'server-build',
  )
}

test(
  'upgrading from the latest release takes the ready build of the next one, hook program included, restarts on it and keeps every local file',
  async () => {
    const files = [
      '.claude/settings.local.json',
      '.claude/worktrees/agent/work.txt',
      '.claude/notes.md',
      'docs/local-notes.md',
    ]
    const release = latestRelease()
    const installed = await startInstalledVersion({
      name: 'release',
      commit: release,
      releases: publishNextRelease(),
    })
    writeLocal({
      folder: installed.folder,
      files,
    })

    installed.upgrade()
    const operation = await waitForUpgradeResult({ home: installed.home })
    expect(operation).toMatchObject({ state: 'done' })
    await until({
      what: 'the restarted server to answer',
      check: async () => {
        const pid = await healthyServerPid({ home: installed.home })

        return pid !== undefined && pid !== installed.pid
      },
    })
    expect(git({
      cwd: installed.folder,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })).toBe(head)
    const active = JSON.parse(readFileSync(
      join(
        installed.folder,
        'dist/active-build.json',
      ),
      'utf8',
    )) as { directory: string }
    expect(existsSync(join(
      installed.folder,
      active.directory,
      'hook-program',
      `${process.platform}-${process.arch}`,
      'othrys-hook',
    ))).toBe(true)
    expect(git({
      cwd: installed.folder,
      args: [
        'status',
        '--porcelain',
        '--untracked-files=no',
      ],
    })).toBe('')

    for (const file of files) {
      expect(readLocalFileOrLegacyStash({
        folder: installed.folder,
        file,
      })).toBe(`local ${file}`)
    }
  },
  INSTALL_MS,
)
