#!/usr/bin/env node
import { cliArguments } from './arguments.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { activeBuildDirectory, recoverPendingBuild } from '#upgrade/pending.ts'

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

const isLauncher = import.meta.dirname === join(
  root,
  'dist/cli',
)
let active: string | undefined

if (isLauncher && command === 'serve' && !argumentsToRun.help && !argumentsToRun.version) {
  const { claimServer } = await import('#core/server-state.ts')

  try {
    const releasePreparationClaim = claimServer({
      prepare: () => {
        recoverPendingBuild({ root })
        active = activeBuildDirectory({ root })
      },
    })
    releasePreparationClaim()
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error)) {
      throw error
    }

    if (error.code === 'ALREADY_RUNNING') {
      active = activeBuildDirectory({ root })
    } else if (error.code !== 'HOME_FORMAT_NEWER' && error.code !== 'HOME_FORMAT_INVALID') {
      throw error
    }
  }
} else if (isLauncher) {
  active = activeBuildDirectory({ root })
}

if (active) {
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
