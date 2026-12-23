import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { expandHome } from '#store/paths.ts'

export function realFolder({ path }: { path: string }): string {
  const folder = resolve(expandHome({ path }))

  try {
    // The native call also returns the name's real case, which macOS ignores when it opens a folder.
    return realpathSync.native(folder)
  } catch {
    return folder
  }
}
