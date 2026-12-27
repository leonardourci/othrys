// Runs for: .github
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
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

const workflow = parse(readFileSync(
  join(
    import.meta.dirname,
    '..',
    '..',
    '.github',
    'workflows',
    'release.yml',
  ),
  'utf8',
)) as Workflow
const CHECK = workflow.jobs.check.steps.find(step => step.name === 'Check the tag, main and the release notes')?.run ?? ''
const CANDIDATE_CHECK = workflow.jobs.check.steps.find(step => step.name === 'Check the candidate commit')?.run ?? ''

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

function releaseCheckout() {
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

  onTestFinished(() => rmSync(
    root,
    {
      recursive: true,
      force: true,
    },
  ))

  return checkout
}

test(
  'the release check refuses a tag until main\'s Tests passed for its commit',
  () => {
    const checkout = releaseCheckout()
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

test(
  'candidate builds accept only the selected main commit and a plain release version',
  () => {
    const checkout = releaseCheckout()
    const main = commit({
      checkout,
      version: '1.2.2',
      message: 'on main',
    })
    const candidate = ({
      sha = main,
      version = '1.3.0',
    } = {}) => spawnSync(
      'bash',
      [
        '-eo',
        'pipefail',
        '-c',
        CANDIDATE_CHECK,
      ],
      {
        cwd: checkout,
        env: {
          ...process.env,
          COMMIT: sha,
          VERSION: version,
        },
        encoding: 'utf8',
      },
    )

    expect(CANDIDATE_CHECK).not.toBe('')
    expect(candidate().status).toBe(0)
    expect(candidate({ sha: 'main' }).status).not.toBe(0)
    expect(candidate({ sha: '0'.repeat(40) }).status).not.toBe(0)
    expect(candidate({ version: '1.3.0\ninjected=value' }).status).not.toBe(0)
    expect(candidate({ version: '1.3' }).status).not.toBe(0)
    expect(candidate({ version: '1.3.0\n' }).status).not.toBe(0)

    git({
      cwd: checkout,
      args: [
        'checkout',
        '-b',
        'unmerged',
      ],
    })
    git({
      cwd: checkout,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'not on main',
      ],
    })
    const unmerged = git({
      cwd: checkout,
      args: [
        'rev-parse',
        'HEAD',
      ],
    }).toString()
      .trim()
    const refused = candidate({ sha: unmerged })
    expect(refused.status).not.toBe(0)
    expect(refused.stdout).toContain('The candidate commit must be on main.')
  },
)
