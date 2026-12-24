import { join } from 'node:path'

// The folder that holds dist/, skills/ and package.json. The source and the build both sit two folders below it.
export const OTHRYS_ROOT = join(
  import.meta.dirname,
  '..',
  '..',
)
