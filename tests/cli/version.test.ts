// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { buildVersion, releaseLine } from '#cli/version.ts'
import { versionName } from '#cli/version-name.ts'
import { git } from '../setup/upgrade.ts'
import { androidVersionCode } from '../../scripts/mobile/android-version.ts'

const repository = join(
  import.meta.dirname,
  '..',
  '..',
)

const commitAt = ({
  root,
  at,
}: {
  root: string
  at: string
}) => {
  process.env.GIT_COMMITTER_DATE = at

  try {
    git({
      cwd: root,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        `Build at ${at}`,
      ],
    })
  } finally {
    delete process.env.GIT_COMMITTER_DATE
  }

  return git({
    cwd: root,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })
}

function checkout() {
  const root = mkdtempSync(join(
    process.env.OTHRYS_HOME!,
    'version-',
  ))
  git({
    cwd: root,
    args: [
      'init',
      '-q',
    ],
  })

  return root
}

test(
  'a canary is named by its merge minute in UTC, with its short commit only when an earlier commit shares that minute',
  async () => {
    const root = checkout()
    const first = commitAt({
      root,
      at: '2026-12-22T21:09:10Z',
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'canary-2026-12-22-2109',
      commit: first,
    })
    git({
      cwd: root,
      args: [
        'tag',
        'v0.3.0',
      ],
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'v0.3.0',
      commit: first,
    })
    const second = commitAt({
      root,
      at: '2026-12-22T21:09:50Z',
    })
    expect(await buildVersion({ root })).toEqual({
      label: `canary-2026-12-22-2109-${second.slice(
        0,
        7,
      )}`,
      commit: second,
    })
    const third = commitAt({
      root,
      at: '2026-12-23T03:00:00+03:00',
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'canary-2026-12-23-0000',
      commit: third,
    })
    expect(await releaseLine({
      root,
      commit: third,
    })).toEqual({
      major: 0,
      minor: 3,
      patch: 1,
      merges: 0,
    })
    commitAt({
      root,
      at: '2026-12-22T23:00:00Z',
    })
    const afterClockSkew = commitAt({
      root,
      at: '2026-12-23T00:00:30Z',
    })
    expect(await buildVersion({ root })).toEqual({
      label: `canary-2026-12-23-0000-${afterClockSkew.slice(
        0,
        7,
      )}`,
      commit: afterClockSkew,
    })
    expect(versionName({ label: 'v0.3.0' })).toBe('v0.3.0')
    expect(versionName({
      label: 'canary-2026-12-23-0000',
      timeZone: 'America/Sao_Paulo',
    })).toContain('2026')
    expect(versionName({
      label: 'canary-2026-12-23-0000',
      timeZone: 'America/Sao_Paulo',
    })).toMatch(/^Canary .*22/)
  },
)

test(
  'an installed short commit recovers its original identity once and keeps display labels short',
  () => {
    const root = checkout()
    const commit = commitAt({
      root,
      at: '2026-12-22T21:09:10Z',
    })
    git({
      cwd: root,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Checkout moved ahead',
      ],
    })
    const out = join(
      root,
      'dist',
    )
    cpSync(
      join(
        repository,
        'dist',
      ),
      out,
      { recursive: true },
    )
    writeFileSync(
      join(
        root,
        'package.json',
      ),
      readFileSync(join(
        repository,
        'package.json',
      )),
    )
    const version = {
      label: 'v0.3.1-canary.68',
      commit: commit.slice(
        0,
        7,
      ),
    }
    writeFileSync(
      join(
        out,
        'version.json',
      ),
      JSON.stringify(version),
    )
    const moduleUrl = pathToFileURL(join(
      out,
      'cli/version.js',
    )).href
    const inspect = () => JSON.parse(execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `const version = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify({ running: version.runningVersion, displayed: version.installedVersion() }))`,
      ],
      {
        cwd: root,
        encoding: 'utf8',
      },
    ))

    const expected = {
      running: {
        ...version,
        commit,
      },
      displayed: `${version.label}+${commit.slice(
        0,
        7,
      )}`,
    }
    const misleadingTag = `refs/tags/${version.commit}`
    git({
      cwd: root,
      args: [
        'update-ref',
        misleadingTag,
        'HEAD',
      ],
    })
    chmodSync(
      out,
      0o555,
    )

    try {
      expect(inspect()).toEqual(expected)
      expect(JSON.parse(readFileSync(
        join(
          out,
          'version.json',
        ),
        'utf8',
      ))).toEqual(version)
    } finally {
      chmodSync(
        out,
        0o755,
      )
    }

    expect(inspect()).toEqual(expected)
    expect(JSON.parse(readFileSync(
      join(
        out,
        'version.json',
      ),
      'utf8',
    ))).toEqual(expected.running)
    rmSync(
      join(
        root,
        '.git',
      ),
      { recursive: true },
    )
    expect(inspect()).toEqual(expected)
  },
)

test(
  'a patch merged from a release branch advances native canaries beyond that stable release',
  async () => {
    const root = checkout()
    commitAt({
      root,
      at: '2026-12-22T21:00:00Z',
    })
    git({
      cwd: root,
      args: [
        'branch',
        '-M',
        'main',
      ],
    })
    git({
      cwd: root,
      args: [
        'tag',
        'v0.6.9',
      ],
    })
    git({
      cwd: root,
      args: [
        'checkout',
        '-q',
        '-b',
        'patch',
      ],
    })
    const patch = commitAt({
      root,
      at: '2026-12-22T21:01:00Z',
    })
    git({
      cwd: root,
      args: [
        'tag',
        '-a',
        'v0.6.10',
        '-m',
        'Patch release',
      ],
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'v0.6.10',
      commit: patch,
    })
    git({
      cwd: root,
      args: [
        'checkout',
        '-q',
        'main',
      ],
    })
    commitAt({
      root,
      at: '2026-12-22T21:02:00Z',
    })
    git({
      cwd: root,
      args: [
        'merge',
        '-q',
        '--no-ff',
        'patch',
        '-m',
        'Keep patch history',
      ],
    })
    const canary = commitAt({
      root,
      at: '2026-12-22T21:03:00Z',
    })
    git({
      cwd: root,
      args: [
        'checkout',
        '-q',
        '-b',
        'unmerged',
      ],
    })
    commitAt({
      root,
      at: '2026-12-22T21:04:00Z',
    })
    git({
      cwd: root,
      args: [
        'tag',
        'v0.99.0',
      ],
    })
    git({
      cwd: root,
      args: [
        'checkout',
        '-q',
        'main',
      ],
    })

    const line = await releaseLine({
      root,
      commit: canary,
    })
    expect(line).toEqual({
      major: 0,
      minor: 6,
      patch: 11,
      merges: 1,
    })
    expect(androidVersionCode(line)).toBeGreaterThan(androidVersionCode({
      major: 0,
      minor: 6,
      patch: 10,
    }))
    expect(await buildVersion({ root })).toEqual({
      label: 'canary-2026-12-22-2103',
      commit: canary,
    })
  },
)
