import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const OTHRYS_ROOT = join(
  import.meta.dirname,
  import.meta.url.endsWith('.ts') ? '../../..' : '../..',
)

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
