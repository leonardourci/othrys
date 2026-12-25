// Runs for: scripts/hook
// Holds: which copies of the hook program and which rules a build carries, and that the copies can run.
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { bundleHookProgram } from '#hook-program-scripts/bundle.ts'

const HOST = `${process.platform}-${process.arch}`
const PROGRAM = 'othrys-hook'

afterEach(() => vi.unstubAllEnvs())

function writeCopies({
  folder,
  event,
}: {
  folder: string
  event: string
}) {
  for (const platform of [
    HOST,
    'other-platform',
  ]) {
    const target = join(
      folder,
      platform,
    )
    mkdirSync(
      target,
      { recursive: true },
    )
    writeFileSync(
      join(
        target,
        PROGRAM,
      ),
      `#!/bin/sh\necho '[{"event":"${event}"}]'\n`,
      { mode: 0o644 },
    )
  }
}

test(
  'a build without Rust carries runnable copies and their rules, those CI made or those of the last build, and reports having none',
  () => {
    vi.stubEnv(
      'PATH',
      '/bin',
    )
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'hook-build-',
    ))
    mkdirSync(
      join(
        root,
        'apps/hook',
      ),
      { recursive: true },
    )
    const build = ({ name }: { name: string }) => bundleHookProgram({
      root,
      out: join(
        root,
        name,
      ),
    })

    const bundled = ({ name }: { name: string }) => {
      const folder = join(
        root,
        name,
        'hook-program',
      )

      for (const platform of [
        HOST,
        'other-platform',
      ]) {
        accessSync(
          join(
            folder,
            platform,
            PROGRAM,
          ),
          constants.X_OK,
        )
      }

      expect(readdirSync(folder).sort()).toEqual([
        HOST,
        'other-platform',
        'rules.json',
      ].sort())

      return JSON.parse(readFileSync(
        join(
          folder,
          'rules.json',
        ),
        'utf8',
      ))
    }

    expect(build({ name: 'none' })).toBe(false)

    writeCopies({
      folder: join(
        root,
        'dist',
        'hook-program',
      ),
      event: 'LastBuild',
    })
    expect(build({ name: 'last' })).toBe(true)
    expect(bundled({ name: 'last' })).toEqual({
      claude: [{ event: 'LastBuild' }],
      codex: [{ event: 'LastBuild' }],
    })

    writeCopies({
      folder: join(
        root,
        'apps/hook',
        'built',
      ),
      event: 'FromCI',
    })
    expect(build({ name: 'ci' })).toBe(true)
    expect(bundled({ name: 'ci' })).toEqual({
      claude: [{ event: 'FromCI' }],
      codex: [{ event: 'FromCI' }],
    })
  },
)

test(
  'a build rejects rules printed by a failing hook program',
  () => {
    vi.stubEnv(
      'PATH',
      '/bin',
    )
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'hook-build-',
    ))
    const target = join(
      root,
      'apps/hook',
      'built',
      HOST,
    )
    mkdirSync(
      target,
      { recursive: true },
    )
    writeFileSync(
      join(
        target,
        PROGRAM,
      ),
      '#!/bin/sh\necho "[]"\nexit 1\n',
    )

    expect(bundleHookProgram({
      root,
      out: join(
        root,
        'out',
      ),
    })).toBe(false)
  },
)
