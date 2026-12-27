import { spawn } from 'node:child_process'
import { userInfo } from 'node:os'
import { delimiter } from 'node:path'
import { signalTree } from '#agents/stop-child.ts'
import { log } from '#diagnostics/diagnostics.ts'

const MARK = 'othrys-shell-path:'
const ANSWER = new RegExp(`${MARK}(.*)\n`)
const SHELL_TIMEOUT_MS = 10_000

const folders = ({ path }: { path: string }) => path.split(delimiter).filter(Boolean)

async function askShell(): Promise<string> {
  const {
    promise,
    resolve,
    reject,
  } = Promise.withResolvers<string>()
  const shell = spawn(
    process.env.SHELL || userInfo().shell || '/bin/sh',
    // KEEP: interactive as well as login, because nvm and most installers write to the file that only an interactive shell reads.
    [
      '-ilc',
      `printf ${MARK}; /usr/bin/printenv PATH`,
    ],
    {
      // KEEP: a group of its own, so that whatever the shell's files start ends with it.
      detached: true,
      stdio: [
        'ignore',
        'pipe',
        'ignore',
      ],
    },
  )
  const timer = setTimeout(
    () => reject(new Error(`The login shell gave no PATH within ${SHELL_TIMEOUT_MS} ms`)),
    SHELL_TIMEOUT_MS,
  )
  let output = ''
  shell.stdout.setEncoding('utf8').on(
    'data',
    (text: string) => {
      output += text
      const answer = ANSWER.exec(output)?.[1]

      if (answer !== undefined) {
        resolve(answer)
      }
    },
  )
  shell.once(
    'error',
    reject,
  )
  shell.once(
    'close',
    () => reject(new Error('The login shell ended without its PATH')),
  )

  try {
    return await promise
  } finally {
    clearTimeout(timer)
    shell.stdout.destroy()

    if (shell.pid) {
      signalTree({
        pid: shell.pid,
        signal: 'SIGKILL',
        groupOnly: shell.exitCode !== null,
      })
    }
  }
}

// An app and a login service start with a short PATH, while people install agents where only their own shell looks, such as nvm's folder.
export async function addShellPath(): Promise<void> {
  try {
    const shellPath = await askShell()

    process.env.PATH = [
      ...new Set([
        ...folders({ path: process.env.PATH ?? '' }),
        ...folders({ path: shellPath }),
      ]),
    ].join(delimiter)
  } catch (error) {
    log({
      level: 'warn',
      operation: 'server.shell-path',
      error,
    })
  }
}
