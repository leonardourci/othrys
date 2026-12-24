import { existsSync, realpathSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { within } from '#store/paths.ts'

// Read once, before a test can change its environment.
const SCRATCH = process.env.OTHRYS_TEST_SCRATCH

const resolved = ({ path }: { path: string }) => existsSync(path) ? realpathSync(path) : path

// Deletes one of the test's own files or folders and refuses any other, such as the home of whoever runs the tests.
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
  const inScratch = SCRATCH !== undefined && real !== SCRATCH && within({
    root: SCRATCH,
    path: real,
  })

  if (!inScratch || within({
    root: ownHome,
    path: real,
  })) {
    throw new Error(`Refusing to delete ${real}: it is outside this test's scratch folder ${SCRATCH}`)
  }

  rmSync(
    path,
    {
      recursive: true,
      force: true,
    },
  )
}
