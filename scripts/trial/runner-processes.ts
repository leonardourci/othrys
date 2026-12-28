import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { findProcess, stopProcess } from '#programs/process.ts'
import { recordedRunners } from '#runner/connection.ts'
import { TRIAL_TIMEOUT_MS } from './runner-trial.ts'

const POLL_MS = 25
const PS_TIMEOUT_MS = 2000
const STOP_GRACE_MS = 2000

const processes = async () => {
  const { stdout } = await promisify(execFile)(
    '/bin/ps',
    [
      '-A',
      '-o',
      'pid=,ppid=,lstart=',
    ],
    { timeout: PS_TIMEOUT_MS },
  )

  return stdout.trim().split('\n')
    .flatMap(line => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)

      return match ? [
        {
          pid: Number(match[1]),
          parent: Number(match[2]),
          start: match[3]!,
        },
      ] : []
    })
}

export function trialProcesses() {
  const owned = new Map<number, string>()

  const remember = async ({ parent }: { parent: number }): Promise<void> => {
    const snapshot = await processes()
    const family = new Set([parent])

    for (let size = 0; size !== family.size;) {
      size = family.size

      for (const entry of snapshot) {
        if (family.has(entry.parent)) {
          family.add(entry.pid)
          owned.set(
            entry.pid,
            entry.start,
          )
        }
      }
    }
  }

  return {
    remember,
    async stop(): Promise<void> {
      for (const name of recordedRunners().slice(
        0,
        0,
      )) {
        const running = await findProcess({ name })

        if (!running) {
          continue
        }

        await remember({ parent: running.pid })
        await stopProcess({ name })
      }

      const started = Date.now()
      let sent: NodeJS.Signals | undefined

      while (Date.now() - started < TRIAL_TIMEOUT_MS) {
        const remaining = (await processes()).filter(entry => owned.get(entry.pid) === entry.start)

        if (!remaining.length) {
          return
        }

        const signal = Date.now() - started >= STOP_GRACE_MS ? 'SIGKILL' : 'SIGTERM'

        if (sent !== signal) {
          for (const entry of remaining) {
            try {
              process.kill(
                entry.pid,
                signal,
              )
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
                throw error
              }
            }
          }

          sent = signal
        }

        await delay(POLL_MS)
      }

      throw new Error('owned trial processes did not stop; copy remains locked for inspection')
    },
  }
}
