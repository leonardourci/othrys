import { fakeGithubTools } from './setup/github.ts'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'
import { writeBuildVersion } from '#cli/version.ts'

const fingerprint = 'f'.repeat(64)
const name = `othrys-voice-${fingerprint}-${process.platform}-${process.arch}`
const run = {
  id: 123,
  head_sha: 'a'.repeat(40),
  head_branch: 'main',
  event: 'push',
  path: '.github/workflows/voice-build.yml',
  conclusion: 'success',
}
const artifacts = [
  {
    name,
    expired: false,
  },
  {
    name: `${name}-manifest`,
    expired: false,
  },
]

function prepare({
  operation,
  runs,
  artifacts,
}: {
  operation: string
  runs: (typeof run)[]
  artifacts: {
    name: string
    expired: boolean
    workflow_run?: { id: number }
  }[]
}) {
  const directory = mkdtempSync(join(
    process.env.OTHRYS_HOME!,
    'voice-reuse-',
  ))
  writeBuildVersion({
    out: directory,
    version: {
      label: 'v0.3.1-canary.1',
      commit: 'b'.repeat(40),
      voiceProgram: fingerprint,
    },
  })
  const calls = join(
    directory,
    'calls.jsonl',
  )
  const output = join(
    directory,
    'output',
  )
  const config = join(
    directory,
    'github.json',
  )
  writeFileSync(
    calls,
    '',
  )
  writeFileSync(
    config,
    JSON.stringify({
      calls,
      runs,
      artifacts,
    }),
  )
  const result = spawnSync(
    process.execPath,
    [
      '--conditions=source',
      'scripts/voice/prepare.ts',
      operation,
      directory,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        ...fakeGithubTools({ answers: 'upgrade-gh-answers.mjs' }),
        OTHRYS_FAKE_UPGRADE_ARTIFACT: config,
      },
    },
  )
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)

  return {
    calls,
    output: readFileSync(
      output,
      'utf8',
    ),
  }
}

test.each([
  {
    scenario: 'complete trusted pair',
    artifacts,
    run,
    available: true,
  },
  {
    scenario: 'a producer disappears after artifact discovery',
    artifacts: [
      ...artifacts,
      {
        ...artifacts[0],
        workflow_run: { id: 999 },
      },
    ],
    run,
    available: true,
  },
  {
    scenario: 'missing manifest',
    artifacts: artifacts.slice(
      0,
      1,
    ),
    run,
    available: false,
  },
  {
    scenario: 'expired program',
    artifacts: [
      {
        name,
        expired: true,
      },
      artifacts[1],
    ],
    run,
    available: false,
  },
  {
    scenario: 'pull request build',
    artifacts,
    run: {
      ...run,
      event: 'pull_request',
    },
    available: false,
  },
  {
    scenario: 'other workflow',
    artifacts,
    run: {
      ...run,
      path: '.github/workflows/build.yml',
    },
    available: false,
  },
])(
  'CI reuses only complete successful main voice builds: $scenario',
  ({
    artifacts,
    run,
    available,
  }) => {
    const {
      calls,
      output,
    } = prepare({
      operation: 'reuse',
      runs: [run],
      artifacts,
    })
    expect(output).toContain(`available=${available}\n`)
    const commands = readFileSync(
      calls,
      'utf8',
    ).trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as string[])
    expect(commands.every(args => args[0] === 'api')).toBe(true)
    expect(commands.some(args => args[1].includes('/actions/artifacts?name='))).toBe(true)
  },
)

test(
  'a commit on main builds only the voice programs that no successful main build has',
  () => {
    const failed = {
      ...run,
      id: 456,
      conclusion: 'failure',
    }
    const program = ({
      target,
      producer = run.id,
      expired = false,
    }: {
      target: string
      producer?: number
      expired?: boolean
    }) => [
      `othrys-voice-${fingerprint}-${target}`,
      `othrys-voice-${fingerprint}-${target}-manifest`,
    ].map(name => ({
      name,
      expired,
      workflow_run: { id: producer },
    }))
    const built = [
      ...program({ target: 'linux-x64' }),
      ...program({ target: 'win32-x64' }),
    ]
    const some = prepare({
      operation: 'missing',
      runs: [
        run,
        failed,
      ],
      artifacts: [
        ...built,
        ...program({
          target: 'darwin-x64',
          expired: true,
        }),
        ...program({
          target: 'linux-arm64',
          producer: failed.id,
        }),
      ],
    })
    expect(some.output).toBe(`fingerprint=${fingerprint}\nrunners=["macos-15","macos-15-intel","ubuntu-24.04-arm"]\n`)
    const all = prepare({
      operation: 'missing',
      runs: [run],
      artifacts: [
        ...built,
        ...program({ target: 'darwin-arm64' }),
        ...program({ target: 'darwin-x64' }),
        ...program({ target: 'linux-arm64' }),
      ],
    })
    expect(all.output).toBe(`fingerprint=${fingerprint}\nrunners=[]\n`)
  },
)
