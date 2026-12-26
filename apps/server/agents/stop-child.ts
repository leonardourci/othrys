import { log } from '#diagnostics/diagnostics.ts'
import type { ChildProcess } from 'node:child_process'

const CHILD_CLOSE_GRACE_MS = 5000

const asked = new WeakSet<ChildProcess>()

export const askedToStop = ({ child }: { child: ChildProcess }) => child.killed || asked.has(child)

export function stopChild({
  child,
  grace = CHILD_CLOSE_GRACE_MS,
}: {
  child: ChildProcess
  grace?: number
}): void {
  asked.add(child)

  const send = ({ signal }: { signal: NodeJS.Signals }) => {
    if (child.pid) {
      signalTree({
        pid: child.pid,
        signal,
        groupOnly: child.exitCode !== null || child.signalCode !== null,
      })
    } else {
      child.kill(signal)
    }
  }

  send({ signal: 'SIGTERM' })
  const timer = setTimeout(
    () => send({ signal: 'SIGKILL' }),
    grace,
  )
  timer.unref()
  child.once(
    'close',
    () => {
      if (!child.pid || !treeAlive({ pid: child.pid })) {
        clearTimeout(timer)
      }
    },
  )
}

// Agents run in a process group of their own, so the tools they start go with them.
export const signalTree = ({
  pid,
  signal,
  groupOnly = false,
}: {
  pid: number
  signal: NodeJS.Signals | 0
  groupOnly?: boolean
}) => {
  for (const target of [
    -pid,
    ...groupOnly ? [] : [pid],
  ]) {
    try {
      process.kill(
        target,
        signal,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        log({
          level: 'warn',
          operation: 'agent.signal',
          name: String(pid),
          error,
        })
      }
    }
  }
}

export const treeAlive = ({ pid }: { pid: number }) => [
  -pid,
  pid,
].some(target => {
  try {
    process.kill(
      target,
      0,
    )

    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
})

// Ends one process and leaves the tools it started running.
export function killProcess({ pid }: { pid: number }): void {
  try {
    process.kill(
      pid,
      'SIGKILL',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}
