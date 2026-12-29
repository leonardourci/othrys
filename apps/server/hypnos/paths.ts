import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'

export const hypnosDir = () => join(
  othrysHome(),
  'hypnos',
)
