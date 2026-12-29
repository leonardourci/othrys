import { spawn } from 'node:child_process'

const STOP_GRACE_MS = 5000

export interface Inhibitor {
  pid: number
  running(): boolean
  close(): Promise<void>
}

export function startMacInhibitor({
  command = '/usr/bin/caffeinate',
  exited,
}: {
  command?: string
  exited({ code }: { code: number | null }): void
}): Promise<Inhibitor> {
  return new Promise((
    resolve,
    reject,
  ) => {
    const child = spawn(
      command,
      [
        '-i',
        '-w',
        String(2_147_483_647),
      ],
      { stdio: 'ignore' },
    )
    let running = true
    let stopping = false
    let ended!: () => void
    const stopped = new Promise<void>(done => ended = done)
    child.unref()
    child.once(
      'error',
      error => {
        running = false
        ended()
        reject(error)
      },
    )
    child.once(
      'exit',
      code => {
        running = false
        ended()

        if (!stopping) {
          exited({ code })
        }
      },
    )
    child.once(
      'spawn',
      () => {
        if (child.pid === undefined) {
          reject(new Error('The idle-sleep inhibitor started without a process ID'))

          return
        }

        resolve({
          pid: child.pid,
          running: () => running,
          close: async () => {
            stopping = true

            if (!running) {
              return
            }

            child.kill('SIGTERM')
            const force = setTimeout(
              () => {
                if (running) {
                  child.kill('SIGKILL')
                }
              },
              STOP_GRACE_MS,
            ).unref()

            try {
              await stopped
            } finally {
              clearTimeout(force)
            }
          },
        })
      },
    )
  })
}
