// Runs for: .github
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { parse } from 'yaml'
import { git } from '../setup/upgrade.ts'

interface Workflow {
  jobs: {
    publish: {
      steps: {
        name?: string
        run?: string
      }[]
    }
  }
}

const workflow = parse(readFileSync(
  join(
    import.meta.dirname,
    '..',
    '..',
    '.github',
    'workflows',
    'changelog.yml',
  ),
  'utf8',
)) as Workflow
const PUBLISH = workflow.jobs.publish.steps.find(step => step.name === 'Replace the changelog branch')?.run ?? ''
const EXECUTABLE = 0o755

const write = ({
  path,
  text,
  mode,
}: {
  path: string
  text: string
  mode?: number
}) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
    { mode },
  )
}

function changelogCheckout() {
  const root = mkdtempSync(join(
    tmpdir(),
    'othrys-changelog-branch-',
  ))
  const origin = join(
    root,
    'origin.git',
  )
  const checkout = join(
    root,
    'checkout',
  )
  const bin = join(
    root,
    'bin',
  )
  git({
    cwd: root,
    args: [
      'init',
      '--quiet',
      '--bare',
      origin,
    ],
  })
  git({
    cwd: root,
    args: [
      'clone',
      '--quiet',
      origin,
      checkout,
    ],
  })

  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(
      root,
      {
        recursive: true,
        force: true,
      },
    )
  })

  const commit = ({
    files,
    at,
  }: {
    files: Record<string, string>
    at: string
  }) => {
    rmSync(
      join(
        checkout,
        'changelog',
      ),
      {
        recursive: true,
        force: true,
      },
    )

    for (const [
      name,
      text,
    ] of Object.entries(files)) {
      write({
        path: join(
          checkout,
          'changelog',
          name,
        ),
        text,
      })
    }

    vi.stubEnv(
      'GIT_COMMITTER_DATE',
      at,
    )
    git({
      cwd: checkout,
      args: [
        'add',
        '--all',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'commit',
        '--quiet',
        '--message',
        'on canary',
      ],
    })
  }

  const publish = ({ tags }: { tags: string[] }) => {
    write({
      path: join(
        bin,
        'gh',
      ),
      text: `#!/usr/bin/env bash\njq "\${@: -1}" <<< '${JSON.stringify(tags.map(tagName => ({ tagName })))}'\n`,
      mode: EXECUTABLE,
    })

    const published = spawnSync(
      'bash',
      [
        '-eo',
        'pipefail',
        '-c',
        PUBLISH,
      ],
      {
        cwd: checkout,
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
        },
        encoding: 'utf8',
      },
    )
    expect(
      published.status,
      published.stdout + published.stderr,
    ).toBe(0)

    const onBranch = ({ args }: { args: string[] }) => git({
      cwd: origin,
      args,
    })

    return {
      commits: onBranch({
        args: [
          'rev-list',
          '--count',
          'changelog',
        ],
      }),
      files: onBranch({
        args: [
          'ls-tree',
          '-r',
          '--name-only',
          'changelog',
        ],
      }),
      changelog: JSON.parse(onBranch({
        args: [
          'show',
          'changelog:changelog.json',
        ],
      })) as unknown,
    }
  }

  return {
    commit,
    publish,
  }
}

test(
  'the changelog branch holds one file with canary\'s notes and the published releases',
  () => {
    const {
      commit,
      publish,
    } = changelogCheckout()
    const first = '# Othrys 0.1.0: First\n\n- **Say "hi".** Run `a\\b`.\n'
    const second = '# Othrys 0.2.0: Second\n'
    const next = '## New\n\n- **Boards.** Quicker.\n'

    commit({
      files: {
        '0.1.0.md': first,
        '0.2.0.md': second,
        'next/2026-01-05-12-quicker-boards.md': next,
        'template.md': '## New\n',
      },
      at: '2026-01-05T23:30:00-03:00',
    })
    expect(publish({ tags: ['v0.1.0'] })).toEqual({
      commits: '1',
      files: 'changelog.json',
      changelog: {
        day: '2026-01-06',
        released: ['0.1.0'],
        notes: {
          '0.1.0.md': first,
          '0.2.0.md': second,
          'next/2026-01-05-12-quicker-boards.md': next,
        },
      },
    })

    commit({
      files: {
        '0.1.0.md': first,
        '0.2.0.md': second,
      },
      at: '2026-01-07T12:00:00Z',
    })
    expect(publish({
      tags: [
        'v0.2.0',
        'v0.1.0',
      ],
    })).toEqual({
      commits: '1',
      files: 'changelog.json',
      changelog: {
        day: '2026-01-07',
        released: [
          '0.2.0',
          '0.1.0',
        ],
        notes: {
          '0.1.0.md': first,
          '0.2.0.md': second,
        },
      },
    })
  },
)
