import { userInfo } from 'node:os'
import { delimiter } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { runFile } from './run-process.ts'

const MARK = 'othrys-shell-path:'
const SHELL_TIMEOUT_MS = 10_000

const folders = ({ path }: { path: string }) => path.split(delimiter).filter(Boolean)

async function readShellPath(): Promise<string | undefined> {
  const { stdout } = await runFile({
    command: process.env.SHELL || userInfo().shell || '/bin/sh',
    // KEEP: interactive as well as login, because nvm and most installers write to the file that only an interactive shell reads.
    args: [
      '-ilc',
      `printf ${MARK}; /usr/bin/printenv PATH`,
    ],
    options: {
      timeout: SHELL_TIMEOUT_MS,
      // KEEP: an interactive shell ignores SIGTERM.
      killSignal: 'SIGKILL',
    },
  })

  if (!stdout.includes(MARK)) {
    return undefined
  }

  return stdout.split(MARK).at(-1)
    ?.split('\n')[0]
}

export async function addShellPath(): Promise<void> {
  let shellPath: string | undefined

  try {
    shellPath = await readShellPath()
  } catch (error) {
    log({
      level: 'warn',
      operation: 'shell-path',
      error,
    })

    return
  }

  if (shellPath === undefined) {
    return
  }

  const known = folders({ path: process.env.PATH ?? '' })

  process.env.PATH = [
    ...new Set([
      ...known,
      ...folders({ path: shellPath }),
    ]),
  ].join(delimiter)
}
