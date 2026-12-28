import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'

export const hypnosDir = () => join(
  othrysHome(),
  'hypnos',
)
export const nightRulesFile = ({ polis }: { polis: string }) => `poleis/${polis}.hypnos.md`
export const nightIdentityFile = ({ polis }: { polis: string }) => `poleis/${polis}.hypnos-id.md`

export const isNightMemory = ({ file }: { file: string }) => file.startsWith('poleis/')
  && (file.endsWith('.hypnos.md') || file.endsWith('.hypnos-id.md'))
