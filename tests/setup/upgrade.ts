import { activatePendingBuild } from '#upgrade/pending.ts'
import { RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'
// A throwaway Othrys folder whose fake pnpm runs the commit's own install.sh and build.sh, so a commit decides what fails.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { vi } from 'vitest'

const CANARY_REF = 'refs/othrys/canary'
const RELEASES = 'https://github.com/leonardourci/othrys/releases'

export function fakeReleases({
  asset = () => new Response(
    null,
    { status: 404 },
  ),
  unpublished = new Set(),
}: {
  asset?({ url }: { url: string }): Response
  unpublished?: ReadonlySet<string>
} = {}): void {
  const originalFetch = globalThis.fetch

  // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
  const fetchRelease: typeof fetch = async (
    input,
    init,
  ) => {
    const url = String(input)

    if (url.startsWith(`${RELEASES}/tag/`)) {
      return new Response(
        null,
        { status: unpublished.has(url.slice(`${RELEASES}/tag/`.length)) ? 404 : 200 },
      )
    }

    return url.startsWith(`${RELEASES}/download/`) ? asset({ url }) : originalFetch(
      input,
      init,
    )
  }

  vi.spyOn(
    globalThis,
    'fetch',
  ).mockImplementation(fetchRelease)
}

export const git = ({
  cwd,
  args,
}: {
  cwd: string
  args: string[]
}) => execFileSync(
  'git',
  [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    ...args,
  ],
  {
    cwd,
    encoding: 'utf8',
    stdio: [
      'ignore',
      'pipe',
      'pipe',
    ],
  },
).trim()

export const building = ({
  version,
  fail = false,
  wait,
}: {
  version: string
  fail?: boolean
  // A file the build waits for, so a test can act while it runs.
  wait?: string
}) => `${wait ? `while [ ! -f '${wait}' ]; do sleep 0.05; done\n` : ''}${fail ? 'echo "type error in build" >&2; exit 1\n' : ''}echo ${version} > built.txt
mkdir -p "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/cli" "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/ui"
echo "process.exit(0)" > "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/cli/othrys.js"
echo '<h1>${version}</h1>' > "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/ui/index.html"
echo '${version}' > "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/built.txt"
echo '{}' > "\${OTHRYS_BUILD_DIRECTORY:-.}/dist/version.json"
`

export function upgradeFolder({
  root,
  initialFiles = {},
}: {
  root: string
  initialFiles?: Record<string, string>
}) {
  const bin = join(
    root,
    'upgrade-bin',
  )
  mkdirSync(
    bin,
    { recursive: true },
  )
  writeFileSync(
    join(
      bin,
      'pnpm',
    ),
    `#!/bin/sh
case "$1" in
  install) if [ -f install.sh ]; then exec sh install.sh; fi ;;
  run) exec sh "$2.sh" ;;
esac
`,
    { mode: 0o755 },
  )
  process.env.PATH = `${bin}:${process.env.PATH}`
  const origin = join(
    root,
    'othrys-origin.git',
  )
  const author = join(
    root,
    'othrys-author',
  )
  const install = join(
    root,
    'othrys-install',
  )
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
    cwd: root,
    args: [
      'clone',
      '-q',
      origin,
      author,
    ],
  })
  git({
    cwd: author,
    args: [
      'checkout',
      '-q',
      '-b',
      'main',
    ],
  })

  const publish = ({
    files,
    message,
    mergePullRequest = false,
  }: {
    files: Record<string, string>
    message: string
    mergePullRequest?: boolean
  }) => {
    if (mergePullRequest) {
      git({
        cwd: author,
        args: [
          'checkout',
          '-q',
          '-b',
          'pull-request',
        ],
      })
      git({
        cwd: author,
        args: [
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          `start ${message}`,
        ],
      })
    }

    for (const [
      name,
      text,
    ] of Object.entries(files)) {
      const path = join(
        author,
        name,
      )
      mkdirSync(
        dirname(path),
        { recursive: true },
      )
      writeFileSync(
        path,
        text,
      )
    }

    git({
      cwd: author,
      args: [
        'add',
        '-A',
      ],
    })
    git({
      cwd: author,
      args: [
        'commit',
        '-q',
        '-m',
        message,
      ],
    })

    if (mergePullRequest) {
      git({
        cwd: author,
        args: [
          'checkout',
          '-q',
          'main',
        ],
      })
      git({
        cwd: author,
        args: [
          'merge',
          '-q',
          '--no-ff',
          '-m',
          `Merge ${message}`,
          'pull-request',
        ],
      })
      git({
        cwd: author,
        args: [
          'branch',
          '-q',
          '-d',
          'pull-request',
        ],
      })
    }

    git({
      cwd: author,
      args: [
        'push',
        '-q',
        'origin',
        'main',
      ],
    })

    return git({
      cwd: author,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
  }

  const release = ({
    tag,
    commit,
    annotated = false,
  }: {
    tag: string
    commit: string
    annotated?: boolean
  }) => {
    const message = annotated ? [
      '-a',
      '-m',
      tag,
    ] : []

    git({
      cwd: author,
      args: [
        'tag',
        ...message,
        tag,
        commit,
      ],
    })
    git({
      cwd: author,
      args: [
        'push',
        '-q',
        'origin',
        `refs/tags/${tag}`,
      ],
    })
  }

  const tags = ({ cwd }: { cwd: string }) => git({
    cwd,
    args: [
      'tag',
      '--list',
    ],
  }).split('\n')
    .filter(Boolean)

  mkdirSync(
    join(
      author,
      'server/store',
    ),
    { recursive: true },
  )
  const first = publish({
    files: {
      ...initialFiles,
      '.gitignore': 'built.txt\ndist/\n',
      'server/store/home-format.json': '{"version":2}',
      'build.sh': building({ version: 'one' }),
    },
    message: 'one',
  })
  git({
    cwd: root,
    args: [
      'clone',
      '-q',
      origin,
      install,
    ],
  })
  execFileSync(
    'sh',
    ['build.sh'],
    { cwd: install },
  )

  const canary = ({ commit }: { commit?: string }) => git({
    cwd: origin,
    args: commit ? [
      'update-ref',
      CANARY_REF,
      commit,
    ] : [
      'update-ref',
      '-d',
      CANARY_REF,
    ],
  })

  const reset = () => {
    canary({})

    for (const tag of tags({ cwd: author })) {
      git({
        cwd: author,
        args: [
          'push',
          '-q',
          'origin',
          '--delete',
          `refs/tags/${tag}`,
        ],
      })
      git({
        cwd: author,
        args: [
          'tag',
          '-d',
          tag,
        ],
      })
    }

    for (const tag of tags({ cwd: install })) {
      git({
        cwd: install,
        args: [
          'tag',
          '-d',
          tag,
        ],
      })
    }

    git({
      cwd: author,
      args: [
        'reset',
        '-q',
        '--hard',
        first,
      ],
    })
    git({
      cwd: author,
      args: [
        'push',
        '-q',
        '--force',
        'origin',
        'main',
      ],
    })
    git({
      cwd: install,
      args: [
        'fetch',
        '-q',
        'origin',
      ],
    })
    git({
      cwd: install,
      args: [
        'checkout',
        '-q',
        '-f',
        'main',
      ],
    })
    git({
      cwd: install,
      args: [
        'reset',
        '-q',
        '--hard',
        first,
      ],
    })
    git({
      cwd: install,
      args: [
        'clean',
        '-q',
        '-fdx',
      ],
    })

    for (const branch of git({
      cwd: install,
      args: [
        'branch',
        '--format=%(refname:short)',
      ],
    }).split('\n')
      .filter(name => name && name !== 'main')) {
      git({
        cwd: install,
        args: [
          'branch',
          '-q',
          '-D',
          branch,
        ],
      })
    }

    // The mark an upgrade cut in the middle leaves.
    rmSync(
      join(
        install,
        git({
          cwd: install,
          args: [
            'rev-parse',
            '--git-path',
            'othrys-upgrade-from',
          ],
        }),
      ),
      { force: true },
    )
    execFileSync(
      'sh',
      ['build.sh'],
      { cwd: install },
    )
  }

  return {
    authorCheckout: author,
    install,
    first,
    publish({
      files,
      ...options
    }: Parameters<typeof publish>[0]): ReturnType<typeof publish> {
      mkdirSync(
        join(
          this.authorCheckout,
          'server/upgrade',
        ),
        { recursive: true },
      )

      return publish({
        ...options,
        files: {
          'server/upgrade/artifacts.ts': `export const RUNTIME_LAYOUT = '${RUNTIME_LAYOUT}'\n`,
          ...files,
        },
      })
    },
    release,
    reset,
    canary,
    activate: ({ commit }: { commit: string }) => {
      writeFileSync(
        join(
          install,
          '.othrys-upgrade/dist/version.json',
        ),
        JSON.stringify({ commit }),
      )
      activatePendingBuild({ root: install })
    },
    head: () => git({
      cwd: install,
      args: [
        'rev-parse',
        'HEAD',
      ],
    }),
    built: () => {
      const pending = join(
        install,
        '.othrys-upgrade/dist/built.txt',
      )
      const pointer = join(
        install,
        'dist/active-build.json',
      )
      const activeDirectory = existsSync(pointer) ? JSON.parse(readFileSync(
        pointer,
        'utf8',
      )).directory : 'dist'
      const active = join(
        install,
        activeDirectory,
        'built.txt',
      )

      return readFileSync(
        existsSync(pending) ? pending : active,
        'utf8',
      ).trim()
    },
  }
}
