#!/usr/bin/env node
import { cliArguments } from './arguments.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { recoverPendingBuild, selectActiveBuild, startupBuildDirectory } from '#upgrade/pending.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { ensureHomeFormat, readFormatVersion } from '#store/home-format.ts'
import { TitanError } from '#store/errors.ts'
import { connectsAgent } from '#setup/agent-action.ts'
import { recordFailedBackupStart } from '#store/backup-retention.ts'
import { othrysHome } from '#store/paths.ts'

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
const isLauncher = import.meta.dirname === join(
  OTHRYS_ROOT,
  'dist/cli',
)

function supportedHomeFormat({ directory }: { directory: string }): number {
  try {
    return readFormatVersion({
      text: readFileSync(
        join(
          directory,
          'store/home-format.json',
        ),
        'utf8',
      ),
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 1
    }

    throw error
  }
}

async function selectBuild() {
  if (!isLauncher) {
    return undefined
  }

  if (command !== 'serve' || argumentsToRun.help || argumentsToRun.version) {
    return selectActiveBuild({ root: OTHRYS_ROOT })
  }

  const { claimServer } = await import('#app/server-state.ts')
  const selected = startupBuildDirectory({ root: OTHRYS_ROOT })
  let active: string | undefined

  try {
    const releasePreparationClaim = await claimServer({
      supportedVersion: selected ? supportedHomeFormat({ directory: selected }) : undefined,
      prepare: () => {
        active = recoverPendingBuild({
          root: OTHRYS_ROOT,
          preflight: ({ directory }) => ensureHomeFormat({
            supportedVersion: directory ? supportedHomeFormat({ directory }) : undefined,
          }),
        })
      },
    })
    releasePreparationClaim()
  } catch (error) {
    if (!(error instanceof TitanError) || error.code !== 'ALREADY_RUNNING') {
      throw error
    }

    return selectActiveBuild({ root: OTHRYS_ROOT })
  }

  return active
}

async function setupRunsInServer(): Promise<boolean> {
  if (command !== 'setup') {
    return false
  }

  const words = argumentsToRun.tokens.flatMap(token => token.kind === 'positional' ? [token.value] : [])

  if (connectsAgent({ words })) {
    return true
  }

  if (words[1] !== 'check') {
    return false
  }

  const { serverRuns } = await import('./client.ts')

  return serverRuns()
}

async function launch() {
  let active: string | undefined

  try {
    active = await selectBuild()
  } catch (error) {
    if (command === 'serve' && !argumentsToRun.help && !argumentsToRun.version) {
      recordFailedBackupStart({ home: othrysHome() })
    }

    const { runCli } = await import('./run.ts')
    const errorArgs = ['serve']

    if (argumentsToRun.json) {
      errorArgs.push('--json')
    }

    await runCli({
      argv: errorArgs,
      stdout: process.stdout,
      stderr: process.stderr,
      beforeCommand: async () => {
        throw error
      },
    })

    return
  }

  if (active) {
    if (command === 'serve' && !argumentsToRun.help && !argumentsToRun.version) {
      process.chdir(active)
    }

    await import(pathToFileURL(join(
      active,
      'cli/othrys.js',
    )).href)
  } else if (argumentsToRun.version) {
    const {
      installedVersion,
      shownVersion,
    } = await import('./version.ts')
    process.stdout.write(argumentsToRun.json ? `${JSON.stringify({ version: installedVersion() })}\n` : `${shownVersion()}\n`)
  } else if (command === 'pause' && !argumentsToRun.help && argumentsToRun.tokens.some(token => token.kind === 'option' && token.name === 'check')) {
    const { runPauseCheck } = await import('#pauses/check.ts')
    const result = runPauseCheck({ args: argumentsToRun.argv.slice(1) })
    process.stdout.write(argumentsToRun.json ? `${JSON.stringify(result)}\n` : `${result.mayRun ? 'allowed' : `paused: ${result.reason}`}\n`)
    process.exitCode = result.mayRun ? 0 : 3
  } else if (!command || argumentsToRun.help || command === 'help' || command === 'serve' || command === 'runner' || (command === 'setup' && !await setupRunsInServer())) {
    await import('./main.ts')
  } else {
    const { forward } = await import('./client.ts')
    await forward({ argv })
  }
}

await launch()
