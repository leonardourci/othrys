import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { bundleHookProgram } from '#hook-program-scripts/bundle.ts'

const HOST = `${process.platform}-${process.arch}`

afterEach(() => vi.unstubAllEnvs())

function write({
  path,
  text,
}: {
  path: string
  text: string
}) {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

test(
  'a build without Rust carries the copies CI made, then those of the last build, and reports having none',
  () => {
    vi.stubEnv(
      'PATH',
      '/nonexistent',
    )
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'hook-build-',
    ))
    const bundled = ({ out }: { out: string }) => readFileSync(
      join(
        root,
        out,
        'hook-program',
        HOST,
        'othrys-hook',
      ),
      'utf8',
    )
    write({
      path: join(
        root,
        'hook-program/Cargo.toml',
      ),
      text: '',
    })
    expect(bundleHookProgram({
      root,
      out: join(
        root,
        'none',
      ),
    })).toBe(false)

    write({
      path: join(
        root,
        'dist/hook-program',
        HOST,
        'othrys-hook',
      ),
      text: 'last build',
    })
    expect(bundleHookProgram({
      root,
      out: join(
        root,
        'last',
      ),
    })).toBe(true)
    expect(bundled({ out: 'last' })).toBe('last build')

    for (const platform of [
      HOST,
      'other-platform',
    ]) {
      write({
        path: join(
          root,
          'hook-program/built',
          platform,
          'othrys-hook',
        ),
        text: 'from CI',
      })
    }

    expect(bundleHookProgram({
      root,
      out: join(
        root,
        'ci',
      ),
    })).toBe(true)
    expect(bundled({ out: 'ci' })).toBe('from CI')
    expect(readdirSync(join(
      root,
      'ci',
      'hook-program',
    )).sort()).toEqual([
      HOST,
      'other-platform',
    ].sort())
  },
)
