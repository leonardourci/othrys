import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { TitanError } from '#store/errors.ts'
import { configuredHome } from '#store/paths.ts'

const PROGRAM = process.platform === 'win32' ? 'othrys-hook.exe' : 'othrys-hook'
const CHECK_TIMEOUT_MS = 3000

export const hookProgramPath = () => join(
  configuredHome(),
  'hooks',
  PROGRAM,
)

function builtFile({ path }: { path: string[] }): string | undefined {
  return [
    join(
      import.meta.dirname,
      '..',
    ),
    join(
      OTHRYS_ROOT,
      'dist',
    ),
  ].map(build => join(
    build,
    'hook-program',
    ...path,
  )).find(file => existsSync(file))
}

const builtProgram = () => builtFile({
  path: [
    `${process.platform}-${process.arch}`,
    PROGRAM,
  ],
})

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
  const file = builtFile({ path: ['rules.json'] })

  if (!file) {
    throw noProgram()
  }

  const rules = JSON.parse(readFileSync(
    file,
    'utf8',
  )) as Record<string, HookRule[]>

  return rules[harness]!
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
