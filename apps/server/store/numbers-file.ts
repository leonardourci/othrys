import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import type { NativePositions } from './native-positions.ts'

export const NUMBERS_FILE = 'numbers.log'

export function saveExistingEventNumbersOnce({
  dir,
  positions,
}: {
  dir: string
  positions: NativePositions
}): void {
  const path = join(
    dir,
    NUMBERS_FILE,
  )

  if (existsSync(path)) {
    return
  }

  try {
    const stage = `${path}.next`
    writeFileSync(
      stage,
      [...positions].map(entry => `${JSON.stringify(entry)}\n`).join(''),
      { mode: 0o600 },
    )
    renameSync(
      stage,
      path,
    )
  } catch (error) {
    log({
      level: 'error',
      operation: 'numbers.file',
      error,
    })
  }
}
