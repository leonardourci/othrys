// Runs for: tests/computer, .github/workflows
// Holds: that the hand-run check of the real driver, which drives windows and quits browsers, does nothing on a computer that somebody uses.
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

test.each([
  {
    what: 'the check itself',
    command: process.execPath,
    args: [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'tests/computer/real-driver/vitest.config.ts',
    ],
    told: 'Start it on a throwaway Mac',
  },
  {
    what: 'the script that gives the driver its permissions',
    command: 'bash',
    args: [
      'tests/computer/real-driver/allow-driver.sh',
      '/Applications/CuaDriver.app',
    ],
    told: 'runs only on a throwaway GitHub Mac',
  },
])(
  '$what refuses to run anywhere but on a throwaway Mac',
  ({
    command,
    args,
    told,
  }) => {
    const {
      status,
      stdout,
      stderr,
    } = spawnSync(
      command,
      args,
      {
        encoding: 'utf8',
        timeout: 30_000,
      },
    )
    expect(status).not.toBe(0)
    expect(`${stdout}${stderr}`).toContain(told)
  },
)
