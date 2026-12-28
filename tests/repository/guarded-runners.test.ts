// Runs for: scripts/trial
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { guardedCopy } from '../../scripts/trial/guarded-copy.ts'

const SCRIPT = join(
  import.meta.dirname,
  '../../scripts/trial/guarded-copy.ts',
)
const BUILD = join(
  import.meta.dirname,
  '../../dist',
)
const COMMAND_TIMEOUT_MS = 20_000

const sourceHome = () => {
  const home = mkdtempSync(join(
    process.env.TMPDIR!,
    'runner-trial-',
  ))
  mkdirSync(join(
    home,
    'titans',
  ))
  writeFileSync(
    join(
      home,
      'home-format.json',
    ),
    '{"version":2}\n',
  )
  writeFileSync(
    join(
      home,
      'settings.json',
    ),
    '{}\n',
  )

  return home
}

const run = ({ args }: { args: string[] }) => spawnSync(
  process.execPath,
  [
    '--conditions=source',
    SCRIPT,
    ...args,
  ],
  {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
  },
)

test.each([
  { flag: '--serve' },
  { flag: '--restart' },
  { flag: '--stop' },
])(
  '$flag refuses an unmarked source home before changing its files',
  ({ flag }) => {
    const home = sourceHome()
    const entries = readdirSync(
      home,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).sort()
    const args = [
      flag,
      home,
    ]

    if (flag !== '--stop') {
      args.push(
        '--build',
        BUILD,
      )
    }

    if (flag === '--serve') {
      args.push('--runners')
    }

    const result = run({ args })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('not a copy made by trial-guarded-copy')
    expect(readdirSync(
      home,
      {
        recursive: true,
        encoding: 'utf8',
      },
    ).sort()).toEqual(entries)
    expect(readFileSync(
      join(
        home,
        'home-format.json',
      ),
      'utf8',
    )).toBe('{"version":2}\n')
    expect(readFileSync(
      join(
        home,
        'settings.json',
      ),
      'utf8',
    )).toBe('{}\n')
  },
)

test.runIf(process.platform !== 'darwin')(
  'runner mode refuses to unlock or serve without macOS sandbox-exec',
  () => {
    const home = sourceHome()
    const copy = join(
      process.env.TMPDIR!,
      'runner-guarded-copy',
    )
    guardedCopy({
      home,
      out: copy,
    })
    const marker = join(
      copy,
      'home-format.json',
    )
    const locked = readFileSync(
      marker,
      'utf8',
    )
    const result = run({
      args: [
        '--serve',
        copy,
        '--build',
        BUILD,
        '--runners',
      ],
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Mac|macOS/)
    expect(readFileSync(
      marker,
      'utf8',
    )).toBe(locked)
  },
)
