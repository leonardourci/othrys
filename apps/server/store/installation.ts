import { join } from 'node:path'

export const OTHRYS_ROOT = join(
  import.meta.dirname,
  import.meta.url.endsWith('.ts') ? '../../..' : '../..',
)
