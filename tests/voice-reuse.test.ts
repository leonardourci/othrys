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
        runs: [run],
        artifacts,
      }),
    )
    const result = spawnSync(
      process.execPath,
      [
        '--conditions=source',
        'scripts/voice/prepare.ts',
        'reuse',
        directory,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: output,
          OTHRYS_GH_AXI: join(
            import.meta.dirname,
            'setup/fixtures/upgrade-gh-axi.mjs',
          ),
          OTHRYS_FAKE_UPGRADE_ARTIFACT: config,
        },
      },
    )
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(readFileSync(
      output,
      'utf8',
    )).toContain(`available=${available}\n`)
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
