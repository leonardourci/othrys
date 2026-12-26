import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { builtFile } from '#store/installation.ts'
import { othrysHome, privateDir } from '#store/storage.ts'

const SYSTEM = `${process.platform}-${process.arch}`
const PROGRAM = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
const EXECUTABLE_MODE = 0o755

const folder = () => join(
  othrysHome(),
  'voice',
  'server',
)

const installedProgram = () => join(
  folder(),
  PROGRAM,
)

const builtProgram = () => process.env.OTHRYS_VOICE_SERVER ?? builtFile({
  path: [
    'voice-server',
    SYSTEM,
    PROGRAM,
  ],
})

export const hasVoiceProgram = () => [
  builtProgram(),
  installedProgram(),
].some(path => path !== undefined && existsSync(path))

// The program keeps running while an upgrade removes the build it came with, so it runs from the home.
export async function installVoiceProgram(): Promise<string> {
  const installed = installedProgram()
  const built = builtProgram()

  if (!built || !existsSync(built)) {
    return installed
  }

  const program = await readFile(built)
  const current = existsSync(installed) ? await readFile(installed) : undefined

  if (!current?.equals(program)) {
    const next = `${installed}.next`
    privateDir({ dir: folder() })
    await rm(
      next,
      { force: true },
    )
    await writeFile(
      next,
      program,
      { mode: EXECUTABLE_MODE },
    )
    await rename(
      next,
      installed,
    )
  }

  return installed
}

// Othrys up to 0.5 downloaded the program into a folder named after the system.
export const removeDownloadedPrograms = () => rm(
  join(
    folder(),
    SYSTEM,
  ),
  {
    recursive: true,
    force: true,
  },
)
