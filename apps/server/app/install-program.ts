import { TitanError } from '#store/errors.ts'
import { findProgram } from './find-program.ts'
import { runProcess } from './run-process.ts'

const INSTALL_TIMEOUT_MS = 5 * 60_000

export function requireNpm({ tool }: { tool: string }): void {
  if (!findProgram({ command: 'npm' })) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${tool} needs npm, which is not installed here`,
      help: ['Install Node.js (https://nodejs.org), then try again'],
    })
  }
}

export const npmErrorCode = ({ stderr }: { stderr: string }) =>
  /^npm error code (\S+)$/m.exec(stderr)?.[1]

// Installs a program for the whole computer; `source` is what npm gets, when that is not the program's name.
export async function installProgram({
  tool,
  source = [tool],
}: {
  tool: string
  source?: string[]
}): Promise<void> {
  requireNpm({ tool })

  const args = [
    'install',
    '-g',
    ...source,
  ]
  const {
    status,
    stderr,
  } = await runProcess({
    command: 'npm',
    args,
    timeout: INSTALL_TIMEOUT_MS,
    cacheMs: 0,
  })

  if (status === 0 && findProgram({ command: tool })) {
    return
  }

  const code = npmErrorCode({ stderr })

  throw new TitanError({
    code: 'UNAVAILABLE',
    message: status === 0
      ? `npm installed ${tool} in a folder that is not on PATH`
      : `npm could not install ${tool}${code ? ` (${code})` : ''}`,
    help: [`Run \`npm ${args.join(' ')}\` in a terminal to see why`],
  })
}
