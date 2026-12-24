import { existsSync, realpathSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { within } from '#store/paths.ts'

const INITIAL_SCRATCH = process.env.OTHRYS_TEST_SCRATCH

const resolved = ({ path }: { path: string }) => existsSync(path) ? realpathSync(path) : path

export function removeScratch({ path }: { path: string }): void {
  if (!existsSync(path)) {
    return
  }

  const real = realpathSync(path)
  const ownHome = resolved({
    path: join(
      userInfo().homedir,
      '.othrys',
    ),
  })
  const inScratch = INITIAL_SCRATCH !== undefined && real !== INITIAL_SCRATCH && within({
    root: INITIAL_SCRATCH,
    path: real,
  })

  if (!inScratch || within({
    root: ownHome,
    path: real,
  })) {
    throw new Error(`Refusing to delete ${real}: it is outside this test's scratch folder ${INITIAL_SCRATCH}`)
  }

  rmSync(
    path,
    {
      recursive: true,
      force: true,
    },
  )
}
