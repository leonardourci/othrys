import { userInfo } from 'node:os'
import { delimiter } from 'node:path'
import { runFile } from './run-process.ts'

const MARK = 'othrys-shell-path:'
const SHELL_TIMEOUT_MS = 10_000

const folders = ({ path }: { path: string }) => path.split(delimiter).filter(Boolean)

// An app and a login service start with a short PATH, while people install agents where only their own shell looks, such as nvm's folder.
export async function addShellPath(): Promise<void> {
  const { stdout } = await runFile({
    command: process.env.SHELL || userInfo().shell || '/bin/sh',
    // KEEP: interactive as well as login, because nvm and most installers write to the file that only an interactive shell reads.
    args: [
      '-ilc',
      `printf ${MARK}; /usr/bin/printenv PATH`,
    ],
    options: {
      timeout: SHELL_TIMEOUT_MS,
      // An interactive shell ignores SIGTERM.
      killSignal: 'SIGKILL',
    },
  })
  const shellPath = stdout.split(MARK).at(-1)
    ?.split('\n')[0] ?? ''
  const known = folders({ path: process.env.PATH ?? '' })

  process.env.PATH = [
    ...new Set([
      ...known,
      ...folders({ path: shellPath }),
    ]),
  ].join(delimiter)
}
