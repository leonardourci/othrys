import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PROGRAM = process.platform === 'win32' ? 'othrys-hook.exe' : 'othrys-hook'
const TARGET = `${process.platform}-${process.arch}`
const HARNESSES = [
  'claude',
  'codex',
]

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

const runnable = ({ folder }: { folder: string }) => {
  const entries = readdirSync(
    folder,
    {
      recursive: true,
      withFileTypes: true,
    },
  )

  for (const entry of entries) {
    if (entry.isFile() && entry.name.startsWith('othrys-hook')) {
      chmodSync(
        join(
          entry.parentPath,
          entry.name,
        ),
        0o755,
      )
    }
  }
}

// Setup reads this file, so it never has to start a program from the package.
function writeRules({ folder }: { folder: string }): boolean {
  const rules: Record<string, unknown> = {}

  for (const harness of HARNESSES) {
    const { stdout } = spawnSync(
      join(
        folder,
        TARGET,
        PROGRAM,
      ),
      [
        'rules',
        harness,
      ],
      { encoding: 'utf8' },
    )

    if (!stdout) {
      return false
    }

    rules[harness] = JSON.parse(stdout)
  }

  writeFileSync(
    join(
      folder,
      'rules.json',
    ),
    JSON.stringify(rules),
  )

  return true
}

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
  } else if (copies) {
    cpSync(
      copies,
      folder,
      { recursive: true },
    )
  } else {
    return false
  }

  runnable({ folder })

  return writeRules({ folder })
}
