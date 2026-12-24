import { rename } from 'node:fs/promises'
import { build } from 'vite'

export async function buildShellUi() {
  const output = await build({
    configFile: 'apps/web/shell.vite.config.ts',
    configLoader: 'native',
  })
  await rename(
    'shells/.build/ui/shell.html',
    'shells/.build/ui/index.html',
  )

  return output
}
