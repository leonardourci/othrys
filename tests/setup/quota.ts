import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { forgetReadings } from '#usage/usage.service.ts'
import { othrysHome } from '#store/paths.ts'
import { removeScratch } from './scratch.ts'

// A reading another test left for a shared login would pick the next test's account.
export async function forgetQuota(): Promise<void> {
  await forgetReadings()
  removeScratch({
    path: join(
      othrysHome(),
      'runtime',
      'quota',
    ),
  })
}

// Lets the fake quota-axi be one version behind until it updates itself; a stuck one never does.
export function oldQuotaTool({ stuck = false }: { stuck?: boolean } = {}): () => void {
  const path = join(
    process.env.TMPDIR!,
    'othrys-run',
    'quota-axi-old',
  )
  writeFileSync(
    path,
    stuck ? 'stuck' : '',
  )
  const update = () => rmSync(
    path,
    { force: true },
  )
  onTestFinished(update)

  return update
}
