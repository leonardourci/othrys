import { join } from 'node:path'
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
