import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '#app/run-process.ts'
import { compareVersions } from '#changelog/seen.ts'
import { readSettings } from '#settings/store.ts'
import { TitanError } from '#store/errors.ts'
import { builtFile } from '#store/installation.ts'
import { isDefaultHome } from '#store/paths.ts'
import type { MachineProgram } from './model.ts'

const OWN_PLATFORM = `${process.platform}-${process.arch}`

const programName = ({ platform }: { platform: string }) =>
  platform.startsWith('win32') ? 'othrys-vitals.exe' : 'othrys-vitals'

const PROGRAM_TIMEOUT_MS = 45_000
const REFUSAL_LENGTH = 200

const installedProgram = () => join(
  process.env.OTHRYS_VITALS_HOME ?? join(
    homedir(),
    '.othrys-vitals',
  ),
  'bin',
  programName({ platform: OWN_PLATFORM }),
)

export function programFor({ platform }: { platform: string }): string | undefined {
  const chosen = process.env.OTHRYS_VITALS_PROGRAM

  if (chosen !== undefined && platform === OWN_PLATFORM) {
    return existsSync(chosen) ? chosen : undefined
  }

  return builtFile({
    path: [
      'vitals',
      platform,
      programName({ platform }),
    ],
  })
}

const ownProgram = () => programFor({ platform: OWN_PLATFORM })

const managed = () => readSettings().settings.machines.here === ''

export function machineProgram(): MachineProgram | undefined {
  return managed() ? {
    installed: existsSync(installedProgram()),
    offered: ownProgram() !== undefined,
  } : undefined
}

let running: Promise<void> | undefined

async function run({
  program,
  action,
}: {
  program: string
  action: 'install' | 'uninstall'
}): Promise<void> {
  const previous = running
  const current = (async () => {
    await previous?.catch(() => undefined)
    const {
      status,
      stderr,
    } = await runProcess({
      command: program,
      args: [action],
      timeout: PROGRAM_TIMEOUT_MS,
    })

    if (status !== 0) {
      throw new TitanError({
        message: stderr.trim().slice(
          0,
          REFUSAL_LENGTH,
        ) || `othrys-vitals did not finish its ${action}`,
        code: 'VITALS_FAILED',
        help: ['`othrys-vitals logs` shows what the program itself did'],
      })
    }
  })()
  running = current

  await current
}

const refuseUnmanaged = () => {
  if (!isDefaultHome()) {
    throw new TitanError({
      message: 'only the Othrys on ~/.othrys installs or removes the othrys-vitals of this computer',
      code: 'VALIDATION_ERROR',
      help: ['Run this in that Othrys, or make ~/.othrys a link to this home'],
    })
  }

  if (!managed()) {
    throw new TitanError({
      message: 'machines.here in settings.json names another othrys-vitals',
      code: 'VALIDATION_ERROR',
      help: ['Empty machines.here to let Othrys manage its own'],
    })
  }
}

export async function installProgram(): Promise<void> {
  const program = ownProgram()

  refuseUnmanaged()

  if (!program) {
    throw new TitanError({
      message: `this build has no othrys-vitals for ${process.platform} ${process.arch}`,
      code: 'NOT_FOUND',
    })
  }

  await run({
    program,
    action: 'install',
  })
}

export async function removeProgram(): Promise<void> {
  refuseUnmanaged()

  const installed = installedProgram()

  if (!existsSync(installed)) {
    return
  }

  await run({
    program: ownProgram() ?? installed,
    action: 'uninstall',
  })
}

const hashOf = async ({ file }: { file: string }) => createHash('sha256').update(await readFile(file))
  .digest('hex')

const versionOf = async ({ program }: { program: string }) => {
  const { stdout } = await runProcess({
    command: program,
    args: ['--version'],
    timeout: PROGRAM_TIMEOUT_MS,
    cacheMs: 0,
  })

  return stdout.trim().split(' ')
    .at(-1) ?? ''
}

export async function updateProgram(): Promise<void> {
  const own = ownProgram()
  const installed = installedProgram()

  if (!own || !managed() || !isDefaultHome() || !existsSync(installed)) {
    return
  }

  if (await hashOf({ file: own }) === await hashOf({ file: installed })) {
    return
  }

  const installedIsNewer = compareVersions({
    first: await versionOf({ program: installed }),
    second: await versionOf({ program: own }),
  }) > 0

  if (!installedIsNewer) {
    await installProgram()
  }
}
