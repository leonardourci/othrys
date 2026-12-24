import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const OTHRYS_ROOT = join(
  import.meta.dirname,
  import.meta.url.endsWith('.ts') ? '../../..' : '../..',
)

// A file that comes with this build, also while the server runs from source.
export function builtFile({ path }: { path: string[] }): string | undefined {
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
    ...path,
  )).find(file => existsSync(file))
}
