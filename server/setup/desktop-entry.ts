import { readSettingsFile } from '#settings/file.ts'
import { withDefaults } from '#settings/settings.ts'
import { DEFAULT_PORT, readHomeServer } from '#core/server-state.ts'
import { startDesktop, stopDesktop, updateDesktopService } from './desktop.ts'
import { join } from 'node:path'

const action = process.argv[2]
const cli = join(
  import.meta.dirname,
  '..',
  'cli',
  'othrys.js',
)

if (action === 'settings') {
  const {
    desktopUpdates,
    desktopUpdateChannel,
  } = withDefaults({ stored: readSettingsFile().document.global })
  console.log(JSON.stringify({
    enabled: desktopUpdates,
    channel: desktopUpdateChannel,
  }))
} else if (action === 'update-service') {
  console.log(JSON.stringify(await updateDesktopService({
    node: process.execPath,
    cli,
  })))
} else if (action === 'probe') {
  console.log(JSON.stringify(await readHomeServer()))
} else if (action === 'start') {
  const result = await startDesktop({
    node: process.execPath,
    cli,
    port: Number(process.env.OTHRYS_DESKTOP_PORT || DEFAULT_PORT),
  })
  console.log(JSON.stringify(result))
} else if (action === 'stop') {
  stopDesktop()
}
