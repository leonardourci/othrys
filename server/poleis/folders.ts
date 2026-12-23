import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { expandHome } from '#store/paths.ts'

// A folder that cannot be read still resolves through the nearest parent that can.
export function realFolder({ path }: { path: string }): string {
  const folder = resolve(expandHome({ path }))
  const parent = dirname(folder)

  try {
    return realpathSync.native(folder)
  } catch {
    return parent === folder ? folder : join(
      realFolder({ path: parent }),
      basename(folder),
    )
  }
}
