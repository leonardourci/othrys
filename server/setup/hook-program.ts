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

export function hookRules({ harness }: { harness: string }): HookRule[] {
  const program = builtProgram() ?? hookProgramPath()

  if (!existsSync(program)) {
    throw noProgram()
  }

  const listed = execFileSync(
    program,
    [
      'rules',
      harness,
    ],
    {
      encoding: 'utf8',
      timeout: CHECK_TIMEOUT_MS,
    },
  )

  // An installed program from before the rule list answers nothing, and this build has none to replace it.
  if (!listed) {
    throw noProgram()
  }

  return JSON.parse(listed) as HookRule[]
}

export function hookStatus(): 'current' | 'outdated' | 'missing' {
  if (!existsSync(hookProgramPath())) {
    return 'missing'
  }

  const built = builtProgram()

  return !built || matches({ built }) ? 'current' : 'outdated'
}

export function installHookProgram(): void {
  const built = builtProgram()

  if (!built) {
    if (existsSync(hookProgramPath())) {
      return
    }

    throw noProgram()
  }

  if (matches({ built })) {
    chmodSync(
      hookProgramPath(),
      0o755,
    )

    return
  }

  const next = join(
    dirname(hookProgramPath()),
    `othrys-hook-${process.pid}${process.platform === 'win32' ? '.exe' : ''}`,
  )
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
