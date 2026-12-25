// Runs for: scripts/vitals
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { bundleVitals } from '#vitals-scripts/bundle.ts'

const PROGRAMS = [
  'darwin-arm64/othrys-vitals',
  'win32-x64/othrys-vitals.exe',
]

function writePrograms({
  folder,
  content,
}: {
  folder: string
  content: string
}) {
  for (const program of PROGRAMS) {
    const file = join(
      folder,
      program,
    )
    mkdirSync(
      join(
        file,
        '..',
      ),
      { recursive: true },
    )
    writeFileSync(
      file,
      content,
      { mode: 0o644 },
    )
  }
}

test(
  'a build carries othrys-vitals ready to run, the one CI made or the one of the last build, and works without any',
  () => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'vitals-build-',
    ))
    const build = ({ name }: { name: string }) => bundleVitals({
      root,
      out: join(
        root,
        name,
      ),
    })

    const expectCarried = ({
      name,
      content,
    }: {
      name: string
      content: string
    }) => {
      for (const program of PROGRAMS) {
        const copy = join(
          root,
          name,
          'vitals',
          program,
        )
        accessSync(
          copy,
          constants.X_OK,
        )
        expect(readFileSync(
          copy,
          'utf8',
        )).toBe(content)
      }
    }

    expect(build({ name: 'none' })).toEqual([])
    expect(existsSync(join(
      root,
      'none',
    ))).toBe(false)

    writePrograms({
      folder: join(
        root,
        'dist/vitals',
      ),
      content: 'last build',
    })
    mkdirSync(
      join(
        root,
        'apps/vitals/built',
      ),
      { recursive: true },
    )
    expect(build({ name: 'last' })).toHaveLength(PROGRAMS.length)
    expectCarried({
      name: 'last',
      content: 'last build',
    })

    writePrograms({
      folder: join(
        root,
        'apps/vitals/built',
      ),
      content: 'from CI',
    })
    expect(build({ name: 'ci' })).toHaveLength(PROGRAMS.length)
    expectCarried({
      name: 'ci',
      content: 'from CI',
    })
  },
)
