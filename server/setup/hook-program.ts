import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { othrysHome } from '#store/storage.ts'

const PROGRAM = process.platform === 'win32' ? 'othrys-hook.exe' : 'othrys-hook'
const CHECK_TIMEOUT_MS = 3000

export const hookProgramPath = () => join(
  othrysHome(),
  'hooks',
  PROGRAM,
)

// Beside this module in a build; in the checkout's build when Node runs the source.
function builtProgram(): string | undefined {
  return [
    join(
      import.meta.dirname,
      '..',
    ),
    join(
      import.meta.dirname,
      '..',
      '..',
      'dist',
    ),
  ].map(build => join(
    build,
    'hook-program',
    `${process.platform}-${process.arch}`,
    PROGRAM,
  )).find(path => existsSync(path))
}

function matches({ built }: { built: string }): boolean {
  const installed = hookProgramPath()

  return existsSync(installed) && readFileSync(installed).equals(readFileSync(built))
}

interface HookRule {
  event: string
  matcher?: string
  only?: string[]
}

const noProgram = () => new TitanError({
  message: `this build has no hook program for ${process.platform} ${process.arch}`,
  code: 'NOT_FOUND',
  help: ['Install Rust from https://rustup.rs, run `pnpm build`, then rerun'],
})

// The program holds the list of rules; setup only registers what it names.
export function hookRules({ harness }: { harness: string }): HookRule[] {
  const program = builtProgram() ?? hookProgramPath()

  if (!existsSync(program)) {
    throw noProgram()
  }

  return JSON.parse(execFileSync(
    program,
    [
      'rules',
      harness,
    ],
    {
      encoding: 'utf8',
      timeout: CHECK_TIMEOUT_MS,
    },
  )) as HookRule[]
}

export function hookStatus(): 'current' | 'outdated' | 'missing' {
  if (!existsSync(hookProgramPath())) {
    return 'missing'
  }

  const built = builtProgram()

  return !built || matches({ built }) ? 'current' : 'outdated'
}

// A running hook keeps the file it started from: the new copy replaces the name, not the content.
export function installHookProgram(): void {
  const built = builtProgram()

  if (!built) {
    if (existsSync(hookProgramPath())) {
      return
    }

    throw noProgram()
  }

  if (matches({ built })) {
    return
  }

  const next = `${hookProgramPath()}.${process.pid}`
  mkdirSync(
    dirname(next),
    { recursive: true },
  )

  try {
    copyFileSync(
      built,
      next,
    )
    chmodSync(
      next,
      0o755,
    )
    const check = spawnSync(
      next,
      { timeout: CHECK_TIMEOUT_MS },
    )

    if (check.status !== 0) {
      throw new TitanError({
        message: `the hook program does not run on this computer: ${check.error?.message ?? `exit ${check.status ?? check.signal}`}`,
        code: 'VALIDATION_ERROR',
        help: ['Install Rust from https://rustup.rs, run `pnpm build`, then rerun'],
      })
    }

    renameSync(
      next,
      hookProgramPath(),
    )
  } finally {
    rmSync(
      next,
      { force: true },
    )
  }
}
