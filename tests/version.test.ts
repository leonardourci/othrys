import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { buildVersion } from '#cli/version.ts'
import { git } from './setup/upgrade.ts'

const repository = join(
  import.meta.dirname,
  '..',
)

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
  git({
    cwd: root,
    args: [
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'First build',
    ],
  })

  return root
}

test(
  'build metadata records the full commit with and without a release tag',
  async () => {
    const root = checkout()
    const commit = git({
      cwd: root,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'v0.0.1-canary.1',
      commit,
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
      commit,
    })
    git({
      cwd: root,
      args: [
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'Next build',
      ],
    })
    expect(await buildVersion({ root })).toEqual({
      label: 'v0.3.1-canary.0',
      commit: git({
        cwd: root,
        args: [
          'rev-parse',
          'HEAD',
        ],
      }),
    })
  },
)

test(
  'an installed short commit recovers its original identity once and keeps display labels short',
  () => {
    const root = checkout()
    const commit = git({
      cwd: root,
      args: [
        'rev-parse',
        'HEAD',
      ],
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
  'packaging uses the recorded build commit even after the checkout moves',
  () => {
    const root = checkout()
    const commit = git({
      cwd: root,
      args: [
        'rev-parse',
        'HEAD',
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
        out,
        'version.json',
      ),
      JSON.stringify({
        label: 'v0.3.1-canary.68',
        commit,
      }),
    )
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
    execFileSync(
      process.execPath,
      [
        '--conditions=source',
        join(
          repository,
          'scripts/build/package-artifact.ts',
        ),
      ],
      {
        cwd: root,
        stdio: 'pipe',
      },
    )
    expect(JSON.parse(readFileSync(
      join(
        out,
        'version.json',
      ),
      'utf8',
    )).commit).toBe(commit)
    expect(JSON.parse(readFileSync(
      join(
        root,
        'server-build/othrys-server.json',
      ),
      'utf8',
    )).commit).toBe(commit)
  },
)
