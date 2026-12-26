// Runs for: .github
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { git } from '../setup/upgrade.ts'

interface Workflow {
  jobs: {
    check: {
      steps: {
        name?: string
        run?: string
      }[]
    }
  }
}

const CHECK = (parse(readFileSync(
  join(
    import.meta.dirname,
    '..',
    '..',
    '.github',
    'workflows',
    'release.yml',
  ),
  'utf8',
)) as Workflow).jobs.check.steps.find(step => step.name === 'Check the tag, main and the release notes')?.run ?? ''

const commit = ({
  checkout,
  version,
  message,
}: {
  checkout: string
  version: string
  message: string
}) => {
  writeFileSync(
    join(
      checkout,
      'package.json',
    ),
    JSON.stringify({ version }),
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
      message,
    ],
  })
  git({
    cwd: checkout,
    args: [
      'push',
      '--quiet',
      'origin',
      'HEAD:refs/heads/main',
    ],
  })

  return git({
    cwd: checkout,
    args: [
      'rev-parse',
      'HEAD',
    ],
  }).toString()
    .trim()
}

const moveCanary = ({
  checkout,
  to,
}: {
  checkout: string
  to: string
}) => git({
  cwd: checkout,
  args: [
    'push',
    '--quiet',
    '--force',
    'origin',
    `${to}:refs/othrys/canary`,
  ],
})

const check = ({ checkout }: { checkout: string }) => spawnSync(
  'bash',
  [
    '-eo',
    'pipefail',
    '-c',
    CHECK,
  ],
  {
    cwd: checkout,
    env: {
      ...process.env,
      TAG: 'v1.2.3',
    },
    encoding: 'utf8',
  },
)

test(
  'the release check refuses a tag until main\'s Tests passed for its commit',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'othrys-release-tag-',
    ))
    const origin = join(
      root,
      'origin.git',
    )
    const checkout = join(
      root,
      'checkout',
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
    const before = commit({
      checkout,
      version: '1.2.2',
      message: 'before the release',
    })
    mkdirSync(join(
      checkout,
      'changelog',
    ))
    writeFileSync(
      join(
        checkout,
        'changelog',
        '1.2.3.md',
      ),
      '# Othrys 1.2.3: Boards open at once\n\nThe board is quicker.\n',
    )
    const released = commit({
      checkout,
      version: '1.2.3',
      message: 'release: 1.2.3',
    })

    const noCanary = check({ checkout })
    expect(noCanary.status).toBe(1)
    expect(noCanary.stdout).toContain('Could not fetch refs/othrys/canary')

    moveCanary({
      checkout,
      to: before,
    })
    const untested = check({ checkout })
    expect(untested.status).toBe(1)
    expect(untested.stdout).toContain(`main's Tests have not passed for ${released} yet.`)

    moveCanary({
      checkout,
      to: released,
    })
    const tested = check({ checkout })
    expect(
      tested.status,
      tested.stdout + tested.stderr,
    ).toBe(0)
  },
)
