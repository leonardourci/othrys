import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PROGRAM = process.platform === 'win32' ? 'othrys-hook.exe' : 'othrys-hook'
const TARGET = `${process.platform}-${process.arch}`

function compile({ source }: { source: string }): string | undefined {
  if (!existsSync(source)) {
    return undefined
  }

  const { status } = spawnSync(
    'cargo',
    [
      'build',
      '--locked',
      '--release',
      '--target-dir',
      'target',
    ],
    {
      cwd: source,
      stdio: [
        'ignore',
        'inherit',
        'inherit',
      ],
    },
  )

  return status === 0 ? join(
    source,
    'target',
    'release',
    PROGRAM,
  ) : undefined
}

// CI puts every platform's copy in hook-program/built. A checkout compiles its own, and one
// without Rust keeps the copies of its last build.
export function bundleHookProgram({
  root,
  out,
}: {
  root: string
  out: string
}): boolean {
  const source = join(
    root,
    'hook-program',
  )
  const folder = join(
    out,
    'hook-program',
  )
  const built = join(
    source,
    'built',
  )
  const compiled = existsSync(join(
    built,
    TARGET,
  )) ? undefined : compile({ source })

  if (compiled) {
    mkdirSync(
      join(
        folder,
        TARGET,
      ),
      { recursive: true },
    )
    copyFileSync(
      compiled,
      join(
        folder,
        TARGET,
        PROGRAM,
      ),
    )

    return true
  }

  const copies = [
    built,
    join(
      root,
      'dist',
      'hook-program',
    ),
  ].find(path => existsSync(join(
    path,
    TARGET,
  )))

  if (!copies) {
    return false
  }

  cpSync(
    copies,
    folder,
    { recursive: true },
  )

  return true
}
