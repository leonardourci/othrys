import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { parse } from 'yaml'
import { RELEASE_TAG } from '#cli/version.ts'
import { git } from './setup/upgrade.ts'
import { until } from './setup/until.ts'

const CANARY_WITH_CLAUDE_DIRECTORY_SYMLINK = '7217258bb59486a29d929746a68a54c6ab2f1c6b'
const INSTALL_MS = 10 * 60_000
const CLAUDE_LOCAL_EXCLUDES = '**/.claude/settings.local.json\n**/.claude/worktrees/\n'

const source = join(
  import.meta.dirname,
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
}: {
  name: string
  commit: string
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
    JSON.stringify({ global: { upgradeChannel: 'canary' } }),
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

const waitForUpgradeResult = ({
  home,
  states,
}: {
  home: string
  states: string[]
}) => until({
  what: `the upgrade to end ${states.join(' or ')}`,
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

    return states.includes(operation.state) ? operation : undefined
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

const status = ({ folder }: { folder: string }) => git({
  cwd: folder,
  args: [
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--ignored=matching',
  ],
})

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

test.each([
  {
    from: 'the latest release',
    name: 'release',
    commit: latestRelease,
    files: [
      '.claude/settings.local.json',
      '.claude/worktrees/agent/work.txt',
      '.claude/notes.md',
      'docs/local-notes.md',
    ],
  },
  {
    from: 'a canary with .claude linked to .agents',
    name: 'linked',
    commit: () => CANARY_WITH_CLAUDE_DIRECTORY_SYMLINK,
    files: [
      '.agents/settings.local.json',
      '.agents/worktrees/agent/work.txt',
      '.agents/notes.md',
      'docs/local-notes.md',
    ],
  },
])(
  'upgrading from $from restarts on the new commit and keeps every local file',
  async ({
    name,
    commit,
    files,
  }) => {
    const installed = await startInstalledVersion({
      name,
      commit: commit(),
    })
    writeLocal({
      folder: installed.folder,
      files,
    })

    installed.upgrade()
    const operation = await waitForUpgradeResult({
      home: installed.home,
      states: [
        'done',
        'current',
        'failed',
        'refused',
      ],
    })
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

test(
  'an update that turns .claude into a link over local files changes nothing and names them',
  async () => {
    const installed = await startInstalledVersion({
      name: 'blocked',
      commit: head,
    })
    const author = join(
      root,
      'author',
    )
    git({
      cwd: root,
      args: [
        'clone',
        '-q',
        origin,
        author,
      ],
    })
    rmSync(
      join(
        author,
        '.claude',
      ),
      { recursive: true },
    )
    symlinkSync(
      '.agents',
      join(
        author,
        '.claude',
      ),
    )
    git({
      cwd: author,
      args: [
        'add',
        '-A',
        '.claude',
      ],
    })
    git({
      cwd: author,
      args: [
        'commit',
        '-q',
        '-m',
        'link the whole .claude folder',
      ],
    })
    const files = [
      '.claude/settings.local.json',
      '.claude/worktrees/agent/work.txt',
      '.claude/notes.md',
    ]
    writeLocal({
      folder: installed.folder,
      files,
    })
    const before = status({ folder: installed.folder })
    const blockedOrigin = join(
      root,
      'blocked-origin.git',
    )
    git({
      cwd: root,
      args: [
        'clone',
        '-q',
        '--bare',
        author,
        blockedOrigin,
      ],
    })
    git({
      cwd: installed.folder,
      args: [
        'remote',
        'set-url',
        'origin',
        blockedOrigin,
      ],
    })

    installed.upgrade()
    const operation = await waitForUpgradeResult({
      home: installed.home,
      states: [
        'done',
        'current',
        'failed',
        'refused',
      ],
    })

    expect(operation).toMatchObject({
      state: 'failed',
      rolledBack: true,
    })

    for (const path of [
      '.claude/settings.local.json',
      '.claude/worktrees/agent/work.txt',
      '.claude/notes.md',
    ]) {
      expect(operation.error).toContain(path)
    }

    expect(status({ folder: installed.folder })).toBe(before)
    expect(git({
      cwd: installed.folder,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })).toBe(head)

    for (const file of files) {
      expect(readFileSync(
        join(
          installed.folder,
          file,
        ),
        'utf8',
      )).toBe(`local ${file}`)
    }

    expect(await healthyServerPid({ home: installed.home })).toBe(installed.pid)
  },
  INSTALL_MS,
)
