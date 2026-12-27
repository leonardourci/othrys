import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const EXECUTABLE_MODE = 0o755

const programFor = ({
  folder,
  platform,
}: {
  folder: BundledProgram
  platform: string
}) => platform.startsWith('win32') ? `othrys-${folder}.exe` : `othrys-${folder}`

export type BundledProgram = 'vitals' | 'voice-server'

export function bundleProgram({
  folder: name,
  root,
  out,
}: {
  folder: BundledProgram
  root: string
  out: string
}): string[] {
  const fromCi = join(
    root,
    'apps',
    name,
    'built',
  )
  const lastBuild = join(
    root,
    'dist',
    name,
  )
  const holdsCopies = ({ folder }: { folder: string }) =>
    existsSync(folder) && readdirSync(folder).length > 0
  const copies = [
    fromCi,
    lastBuild,
  ].find(folder => holdsCopies({ folder }))

  if (!copies) {
    return []
  }

  const platforms = readdirSync(copies).filter(platform => existsSync(join(
    copies,
    platform,
    programFor({
      folder: name,
      platform,
    }),
  )))

  for (const platform of platforms) {
    const program = programFor({
      folder: name,
      platform,
    })
    const folder = join(
      out,
      name,
      platform,
    )
    const copy = join(
      folder,
      program,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    copyFileSync(
      join(
        copies,
        platform,
        program,
      ),
      copy,
    )
    chmodSync(
      copy,
      EXECUTABLE_MODE,
    )
  }

  return platforms
}
