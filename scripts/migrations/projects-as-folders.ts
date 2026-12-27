import { claimServer } from '#app/server-state.ts'
import { othrysHome } from '#store/paths.ts'
import { backUpOldFormat } from '#store/format-backup.ts'
import { copyIntoNewLayout, removeOldLayout, switchHomeFormat, verifyNewLayout } from '#store/layout-migration.ts'

const home = othrysHome()
const release = await claimServer()

try {
  if (process.argv[2] === 'cleanup') {
    console.log(`removed the old folders of ${removeOldLayout({ home })} tasks`)
  } else {
    for (const file of backUpOldFormat({ home })?.skipped ?? []) {
      console.warn(`not in the backup, because it cannot be read: ${file}`)
    }

    const manifest = copyIntoNewLayout({ home })
    const problems = verifyNewLayout({ home })

    if (problems.length) {
      console.error(`${problems.length} problems, nothing switched:\n${problems.slice(
        0,
        20,
      ).join('\n')}`)
      process.exitCode = 1
    } else {
      switchHomeFormat({ home })
      console.log(`copied and verified ${manifest.items.length} tasks and ${manifest.memory.length} memory files; the originals stay until \`pnpm migrate-projects-as-folders cleanup\``)
    }
  }
} finally {
  release()
}
