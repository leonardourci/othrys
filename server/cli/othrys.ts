#!/usr/bin/env node
import { cliArguments } from './arguments.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { activeBuildDirectory, activateAfterStopped } from '#upgrade/pending.ts'

const argv = process.argv.slice(2)
let argumentsToRun: ReturnType<typeof cliArguments>

try {
  argumentsToRun = cliArguments({ argv })
} catch (error) {
  if (!(error instanceof TypeError) || !('code' in error) || !String(error.code).startsWith('ERR_PARSE_ARGS')) {
    throw error
  }

  argumentsToRun = cliArguments({ argv: [] })
}

const command = argumentsToRun.argv[0]
const root = join(
  import.meta.dirname,
  '..',
  '..',
)

if (command === 'serve' && !argumentsToRun.help) {
  activateAfterStopped({ root })
}

const active = activeBuildDirectory({ root })

if (active && active !== join(
  import.meta.dirname,
  '..',
)) {
  await import(pathToFileURL(join(
    active,
    'cli/othrys.js',
  )).href)
} else if (argumentsToRun.version) {
  const { installedVersion } = await import('./version.ts')
  const version = installedVersion()
  process.stdout.write(argumentsToRun.json ? `${JSON.stringify({ version })}\n` : `${version}\n`)
} else if (!command || argumentsToRun.help || command === 'serve' || command === 'setup') {
  await import('./main.ts')
} else {
  const { forward } = await import('./client.ts')
  await forward({ argv })
}
