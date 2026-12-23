import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { expandHome } from '#store/paths.ts'

export function realFolder({ path }: { path: string }): string {
  let folder = resolve(expandHome({ path }))
  const missing: string[] = []

  while (folder !== dirname(folder)) {
    try {
      return join(realpathSync.native(folder), ...missing)
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error
      }

      const parent = dirname(folder)

      missing.unshift(basename(folder))
      folder = parent
    }
  }

  return join(realpathSync.native(folder), ...missing)
}
