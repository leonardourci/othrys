// Runs for: scripts/build
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { bundleProgram } from '#build-scripts/bundle-program.ts'

const programsOf = ({ folder }: { folder: string }) => [
  `darwin-arm64/othrys-${folder}`,
  `win32-x64/othrys-${folder}.exe`,
]

function writePrograms({
  folder,
  programs,
  content,
}: {
  folder: string
  programs: string[]
  content: string
}) {
  for (const program of programs) {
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

test.each([
  { folder: 'vitals' },
  { folder: 'voice-server' },
] as const)(
  'a build carries othrys-$folder ready to run, the one CI made or the one of the last build, and works without any',
  ({ folder }) => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'program-build-',
    ))
    const programs = programsOf({ folder })
    const build = ({ name }: { name: string }) => bundleProgram({
      folder,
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
      for (const program of programs) {
        const copy = join(
          root,
          name,
          folder,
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
        'dist',
        folder,
      ),
      programs,
      content: 'last build',
    })
    mkdirSync(
      join(
        root,
        'apps',
        folder,
        'built',
      ),
      { recursive: true },
    )
    expect(build({ name: 'last' })).toHaveLength(programs.length)
    expectCarried({
      name: 'last',
      content: 'last build',
    })

    writePrograms({
      folder: join(
        root,
        'apps',
        folder,
        'built',
      ),
      programs,
      content: 'from CI',
    })
    expect(build({ name: 'ci' })).toHaveLength(programs.length)
    expectCarried({
      name: 'ci',
      content: 'from CI',
    })
  },
)

test(
  'a build folder from before the programs were kept for each system holds no program to carry',
  () => {
    const root = mkdtempSync(join(
      process.env.TMPDIR!,
      'program-build-old-',
    ))
    const old = join(
      root,
      'dist/voice-server',
    )
    mkdirSync(
      old,
      { recursive: true },
    )
    writeFileSync(
      join(
        old,
        'othrys-voice-server',
      ),
      'bare program',
    )
    expect(bundleProgram({
      folder: 'voice-server',
      root,
      out: join(
        root,
        'out',
      ),
    })).toEqual([])
  },
)
