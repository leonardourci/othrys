// Runs for: install.sh, apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/upgrade, apps/web/src/upgrade
// Holds: installs the latest release, then runs its installed upgrader against the tested commit packed as the next release, to check that it takes that ready build with its hook program, restarts on it and preserves local files. The same for an installation that install.sh made, on a computer without pnpm, to canary and back. It needs full git history with tags.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { parse } from 'yaml'
import { RELEASE_TAG } from '#cli/version.ts'
import { git } from '../setup/upgrade.ts'
import { fakeGithubTools } from '../setup/github.ts'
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

async function serveInstalled({
  folder,
  home,
  releases,
  computer = {},
}: {
  folder: string
  home: string
  releases: string
  computer?: NodeJS.ProcessEnv
}) {
  const cli = join(
    folder,
    'dist/cli/othrys.js',
  )
  const env = {
    ...process.env,
    ...computer,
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

  return serveInstalled({
    folder,
    home,
    releases,
  })
}

const waitForUpgradeResult = ({
  home,
  nth = 1,
}: {
  home: string
  nth?: number
}) => until({
  what: `the upgrade to end ${UPGRADE_ENDED.join(' or ')}`,
  timeoutMs: INSTALL_MS,
  check: () => {
    const log = join(
      home,
      'titans/default/titan.log',
    )
    const reports = readFileSync(
      log,
      'utf8',
    ).split('\n')
      .slice(
        0,
        -1,
      )
      .filter(line => line.includes('"type":"othrys.upgrade"'))
      .map(line => JSON.parse(line).event.data as {
        id: string
        state: string
        error?: string
        rolledBack?: boolean
      })
    const [id] = [...new Set(reports.map(report => report.id))].slice(nth - 1)
    const operation = reports.findLast(report => report.id === id)

    return operation && UPGRADE_ENDED.includes(operation.state) ? operation : undefined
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

const packRelease = ({
  version,
  commit,
  stable = true,
}: {
  version: string
  commit: string
  stable?: boolean
}): string => {
  const folder = join(
    root,
    `release-${version}`,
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
      commit,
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
      ...stable ? ['--stable'] : [],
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

  return join(
    folder,
    'server-build',
  )
}

const publishNextRelease = (): string => {
  const version = '99.0.0'
  git({
    cwd: origin,
    args: [
      'tag',
      `v${version}`,
      head,
    ],
  })

  return packRelease({
    version,
    commit: head,
  })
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

const commitOn = ({
  repository,
  parent,
  message,
}: {
  repository: string
  parent: string
  message: string
}) => git({
  cwd: repository,
  args: [
    'commit-tree',
    `${parent}^{tree}`,
    '-p',
    parent,
    '-m',
    message,
  ],
})

test(
  'an installation made by install.sh on a computer without pnpm upgrades to the next release, to canary and back',
  async () => {
    const repository = join(
      root,
      'script-origin.git',
    )
    git({
      cwd: root,
      args: [
        'clone',
        '-q',
        '--bare',
        origin,
        repository,
      ],
    })
    const next = commitOn({
      repository,
      parent: head,
      message: 'next release',
    })
    const canary = commitOn({
      repository,
      parent: next,
      message: 'on main',
    })

    for (const [
      ref,
      commit,
    ] of Object.entries({
        'refs/tags/v98.0.0': head,
        'refs/tags/v98.1.0': next,
        'refs/heads/main': canary,
        'refs/othrys/canary': canary,
      })) {
      git({
        cwd: repository,
        args: [
          'update-ref',
          ref,
          commit,
        ],
      })
    }

    // KEEP: the other test may have published a newer made-up release in the shared origin.
    for (const tag of git({
      cwd: repository,
      args: [
        'tag',
        '--list',
        'v99*',
      ],
    }).split('\n')
      .filter(Boolean)) {
      git({
        cwd: repository,
        args: [
          'tag',
          '--delete',
          tag,
        ],
      })
    }

    const releases = join(
      root,
      'script-releases',
    )

    for (const [
      version,
      commit,
    ] of Object.entries({
        '98.0.0': head,
        '98.1.0': next,
      })) {
      cpSync(
        packRelease({
          version,
          commit,
        }),
        releases,
        { recursive: true },
      )
    }

    const user = join(
      root,
      'script-user',
    )
    const bin = join(
      user,
      'bin',
    )
    const npxCalls = join(
      user,
      'npx-calls',
    )
    mkdirSync(
      bin,
      { recursive: true },
    )
    symlinkSync(
      process.execPath,
      join(
        bin,
        'node',
      ),
    )

    for (const [
      name,
      body,
    ] of Object.entries({
        npx: `echo "$*" >> "${npxCalls}"\nshift 2\nexec "${process.env.OTHRYS_TEST_PNPM}" "$@"`,
        curl: `cp "${releases}/\${4##*/}" "$3"`,
        systemctl: 'exit 1',
        launchctl: 'exit 1',
      })) {
      writeFileSync(
        join(
          bin,
          name,
        ),
        `#!/bin/sh\n${body}\n`,
        { mode: 0o755 },
      )
    }

    const gitConfig = join(
      user,
      'gitconfig',
    )
    writeFileSync(
      gitConfig,
      `[url "${repository}"]\n  insteadOf = https://github.com/leonardourci/othrys.git\n`,
    )
    const folder = join(
      user,
      'source',
    )
    const home = join(
      user,
      'othrys-home',
    )
    const canaryCalls = join(
      user,
      'canary-calls.jsonl',
    )
    const canaryConfig = join(
      user,
      'canary.json',
    )
    writeFileSync(
      canaryConfig,
      JSON.stringify({
        calls: canaryCalls,
        commit: canary,
        assets: packRelease({
          version: '98.2.0',
          commit: canary,
          stable: false,
        }),
      }),
    )
    const computer = {
      ...fakeGithubTools({ answers: 'upgrade-gh-answers.mjs' }),
      OTHRYS_FAKE_UPGRADE_ARTIFACT: canaryConfig,
      HOME: user,
      PATH: `${bin}:/usr/bin:/bin`,
      GIT_CONFIG_GLOBAL: gitConfig,
      OTHRYS_SOURCE: folder,
      OTHRYS_HOME: home,
    }
    const env = {
      ...process.env,
      ...computer,
    }
    expect(spawnSync(
      '/bin/sh',
      [
        '-c',
        'command -v pnpm',
      ],
      { env },
    ).status).not.toBe(0)

    const pasted = spawnSync(
      '/bin/sh',
      [],
      {
        env,
        cwd: user,
        encoding: 'utf8',
        input: readFileSync(
          join(
            source,
            'install.sh',
          ),
          'utf8',
        ).replace(
          '\nRELEASE=\n',
          '\nRELEASE=v98.0.0\n',
        ),
      },
    )
    // KEEP: this computer has no working login service, so the script ends with the command that starts Othrys.
    expect(pasted.stderr).toContain(`node ${folder}/dist/cli/othrys.js serve`)

    const checkout = () => git({
      cwd: folder,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    expect(checkout()).toBe(head)

    const settings = join(
      home,
      'settings.json',
    )
    mkdirSync(
      home,
      { recursive: true },
    )

    const follow = ({ channel }: { channel: string }) => {
      const document = existsSync(settings) ? JSON.parse(readFileSync(
        settings,
        'utf8',
      )) : {}
      writeFileSync(
        settings,
        JSON.stringify({
          ...document,
          global: {
            ...document.global,
            upgradeChannel: channel,
          },
        }),
      )
    }

    follow({ channel: 'stable' })
    const installed = await serveInstalled({
      folder,
      home,
      releases,
      computer,
    })
    let { pid } = installed

    for (const [
      index,
      {
        channel,
        commit,
      },
    ] of [
        {
          channel: 'stable',
          commit: next,
        },
        {
          channel: 'canary',
          commit: canary,
        },
        {
          channel: 'stable',
          commit: next,
        },
      ].entries()) {
      follow({ channel })
      installed.upgrade()
      expect(await waitForUpgradeResult({
        home,
        nth: index + 1,
      })).toMatchObject({ state: 'done' })
      expect(checkout()).toBe(commit)
      pid = await until({
        what: `the server to run again after upgrade ${index + 1}`,
        check: async () => {
          const running = await healthyServerPid({ home })

          return running === pid ? undefined : running
        },
      })
    }

    const downloads = readFileSync(
      canaryCalls,
      'utf8',
    ).trim()
      .split('\n')
      .map(line => JSON.parse(line) as string[])
      .filter(args => args[0] === 'run' && args[1] === 'download')
    expect(downloads).toHaveLength(1)
    expect(downloads[0]).toContain(`othrys-build-${canary}`)

    const invocations = readFileSync(
      npxCalls,
      'utf8',
    )
    expect(invocations).toMatch(/^--yes pnpm@11 install --frozen-lockfile$/m)
    expect(invocations).not.toContain('run build')
  },
)
