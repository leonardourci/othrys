// This entry runs with Electron's Node runtime, outside the browser process.
import { readHomeServer } from '#core/server-state.ts'
import { startDesktop, stopDesktop } from './desktop.ts'
import { join } from 'node:path'

const action = process.argv[2]

if (action === 'probe') {
  console.log(JSON.stringify(await readHomeServer()))
} else if (action === 'start') {
  const result = await startDesktop({
    node: process.execPath,
    cli: join(
      import.meta.dirname,
      '..',
      'cli',
      'othrys.js',
    ),
    port: Number(process.env.OTHRYS_DESKTOP_PORT || 4747),
  })
  console.log(JSON.stringify(result))
} else if (action === 'stop') {
  stopDesktop()
}
