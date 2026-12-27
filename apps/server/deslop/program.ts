import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findProgram } from '#app/find-program.ts'
import { installProgram, npmErrorCode, requireNpm } from '#app/install-program.ts'
import { runProcess } from '#app/run-process.ts'
import { TitanError } from '#store/errors.ts'
import { FIRST_DOWNLOAD_MS } from './limits.ts'
import { newestVersion, packageUrl } from './releases.ts'

const TOOL = 'deslop'
const ANSWER_MS = 20_000
const UNKNOWN_COMMAND = /Unknown command|USAGE/
// npm 12 refuses a package from a URL without it; older versions ignore it.
const FROM_URL = '--allow-remote=root'

interface Program {
  command: string
  args: string[]
  timeout: number
}

interface Answer {
  value?: unknown
  tooOld: boolean
}

async function newestPackage(): Promise<string> {
  const version = await newestVersion()

  if (!version) {
    throw new TitanError({
      message: 'GitHub did not say which deslop is the newest; try again later',
      code: 'UNAVAILABLE',
    })
  }

  return packageUrl({ version })
}

// The repository pins its own version; only a configuration of this computer is read by the computer's own.
export function installedProgram({
  folder,
  inRepository,
}: {
  folder: string
  inRepository: boolean
}): Program {
  const own = join(
    folder,
    'node_modules',
    '.bin',
    TOOL,
  )
  const onThisComputer = inRepository ? undefined : findProgram({ command: TOOL })
  const command = existsSync(own) ? own : onThisComputer

  if (command === undefined) {
    throw new TitanError({
      message: 'deslop is not installed in this project’s folder; install its packages first',
      code: 'NOT_FOUND',
    })
  }

  return {
    command,
    args: [],
    timeout: ANSWER_MS,
  }
}

// The newest release, which npm downloads once and keeps in its cache.
export async function newestProgram(): Promise<Program> {
  requireNpm({ tool: TOOL })

  return {
    command: 'npm',
    args: [
      'exec',
      '--yes',
      '--loglevel=error',
      FROM_URL,
      `--package=${await newestPackage()}`,
      '--',
      TOOL,
    ],
    timeout: FIRST_DOWNLOAD_MS,
  }
}

// KEEP: a deslop that is already here may be newer, linked or wrapped by the owner, so it is never replaced.
export async function installWhereMissing(): Promise<void> {
  if (!findProgram({ command: TOOL })) {
    await installProgram({
      tool: TOOL,
      source: [
        FROM_URL,
        await newestPackage(),
      ],
    })
  }
}

export function parsed({ text }: { text: string }): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

export async function askDeslop({
  program,
  folder,
  args,
  input,
}: {
  program: Program
  folder: string
  args: string[]
  input?: string
}): Promise<Answer> {
  const {
    stdout,
    stderr,
  } = await runProcess({
    command: program.command,
    args: [
      ...program.args,
      ...args,
      '--json',
    ],
    cwd: folder,
    input,
    timeout: program.timeout,
    cacheMs: input === undefined ? 0 : undefined,
  })
  const value = parsed({ text: stdout })
  const said = `${stdout}${stderr}`
  const tooOld = value === undefined && UNKNOWN_COMMAND.test(said)

  if (value === undefined && !tooOld && program.command === 'npm') {
    const code = npmErrorCode({ stderr })

    throw new TitanError({
      message: `npm could not run deslop${code ? ` (${code})` : ''}`,
      code: 'UNAVAILABLE',
      help: [`Run \`npm ${program.args.join(' ')} --version\` in the project's folder to see why`],
    })
  }

  if (value === undefined && !tooOld) {
    throw new TitanError({
      message: `deslop gave no answer about its configuration: ${said.trim().split('\n')[0] || 'it said nothing'}`,
      code: 'UNAVAILABLE',
    })
  }

  return {
    value,
    tooOld,
  }
}
