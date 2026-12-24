import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const EXECUTABLE_MODE = 0o755

const programFor = ({ platform }: { platform: string }) =>
  platform.startsWith('win32') ? 'othrys-vitals.exe' : 'othrys-vitals'

export function bundleVitals({
  root,
  out,
}: {
  root: string
  out: string
}): string[] {
  const fromCi = join(
    root,
    'apps/vitals/built',
  )
  const lastBuild = join(
    root,
    'dist/vitals',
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

  const platforms = readdirSync(copies)

  for (const platform of platforms) {
    const program = programFor({ platform })
    const folder = join(
      out,
      'vitals',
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
