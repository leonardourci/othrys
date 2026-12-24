import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { forgetReadings } from '#usage/usage.service.ts'
import { othrysHome } from '#store/paths.ts'

// A reading another test left for a shared login would pick the next test's account.
export async function forgetQuota(): Promise<void> {
  await forgetReadings()
  rmSync(
    join(
      othrysHome(),
      'runtime',
      'quota',
    ),
    {
      recursive: true,
      force: true,
    },
  )
}
