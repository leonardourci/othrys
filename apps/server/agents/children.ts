import { log } from '#diagnostics/diagnostics.ts'
import type { ChildProcess } from 'node:child_process'
import type { AgentProcess } from './provider.ts'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { titanDir } from '#store/home-migration.ts'
import { processStart } from '#app/server-state.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { TitanError } from '#store/errors.ts'

const OLD_HOST_STOP_MS = 30_000
// How long the start waits for an earlier server's agents and their tools to be gone.
const SWEEP_WAIT_MS = 10_000
const SWEEP_POLL_MS = 50
const STOP_GRACE_MS = 2000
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
const signalTree = ({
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

const treeAlive = ({ pid }: { pid: number }) => [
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

// Agent processes the server started, by pid and start time. A server that died without stopping them
// leaves them here; the next start stops them before it resumes their sessions, so no session runs twice.
type Recorded = {
  pid: number
  start: string
  task?: string
  preserveTools?: true
}

function recordedProcess({ value }: { value: unknown }): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }

  const pid = 'pid' in value ? value.pid : undefined
  const validPid = typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0
  const validStart = 'start' in value && typeof value.start === 'string' && value.start.trim().length > 0
  const validTask = !('task' in value) || typeof value.task === 'string'
  const validPreserveTools = !('preserveTools' in value) || value.preserveTools === true

  return validPid && validStart && validTask && validPreserveTools
}

const childrenPath = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  'children.json',
)

const read = ({
  path,
  strict = false,
}: {
  path: string
  strict?: boolean
}): Recorded[] => {
  try {
    const recorded: unknown = JSON.parse(readFileSync(
      path,
      'utf8',
    ))

    if (!Array.isArray(recorded) || !recorded.every(
      (value: unknown) => recordedProcess({ value }),
    )) {
      throw new TypeError('Invalid recorded processes')
    }

    return recorded as Recorded[]
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'

    if (strict && !missing) {
      throw new TitanError({
        message: `Cannot verify recorded processes: ${path}`,
        code: 'AGENT_STOP_FAILED',
      })
    }

    return []
  }
}

const verified = async ({
  pid,
  start,
  localTime,
}: Recorded & { localTime?: boolean }) => await processStart({
  pid,
  localTime,
}) === start

export function trackChildren({
  titanId,
  task,
}: {
  titanId: string
  task?: string
}) {
  const path = task ? join(
    taskRuntimeDir({ task }),
    'children.json',
  ) : childrenPath({ titanId })
  const live = new Map<number, Recorded>()
  const save = () => replaceFile({
    path,
    text: JSON.stringify([...live.values()]),
  })

  const retained = async ({ child }: { child: Recorded }) => {
    const start = await processStart({ pid: child.pid })

    return (start === null || start === child.start) && treeAlive({ pid: child.pid })
  }

  const registrations = new Set<Promise<void>>()
  const stopping = new Map<string, Promise<void>>()

  const stop = async ({ task }: { task?: string }) => {
    await Promise.allSettled(registrations)
    const recorded = [...live.values()].filter(child => task === undefined || child.task === task)

    if (!recorded.length) {
      return
    }

    // A group id stays unused while its group lives, so after this check the pid alone names the group.
    const owned: Recorded[] = []

    for (const child of recorded) {
      if (!await retained({ child })) {
        continue
      }

      owned.push(child)
      signalTree({
        pid: child.pid,
        signal: 'SIGTERM',
      })
    }

    const grace = Date.now() + STOP_GRACE_MS
    const end = Date.now() + SWEEP_WAIT_MS
    const alive = () => owned.filter(child => treeAlive({ pid: child.pid }))

    while (alive().length) {
      if (Date.now() >= grace) {
        for (const child of alive()) {
          signalTree({
            pid: child.pid,
            signal: 'SIGKILL',
          })
        }
      }

      if (Date.now() >= end) {
        const pids = alive().map(child => child.pid)
          .join(', ')

        throw new TitanError({
          message: `Agent process groups for ${task} did not stop: ${pids}`,
          code: 'AGENT_STOP_FAILED',
          help: [`Stop processes ${pids} yourself, then retry the cleanup`],
        })
      }

      await delay(SWEEP_POLL_MS)
    }

    for (const child of recorded) {
      live.delete(child.pid)
    }

    save()
  }

  return {
    async stopAll() {
      for (const child of read({
        path,
        strict: true,
      })) {
        if (!await retained({ child }) || live.has(child.pid)) {
          continue
        }

        live.set(
          child.pid,
          child,
        )
      }

      await stop({})
    },
    tasks() {
      return new Set([...live.values()].flatMap(child => child.task ? [child.task] : []))
    },
    associate({
      pid,
      task,
    }: {
      pid: number
      task: string
    }) {
      const child = live.get(pid)

      if (child) {
        child.task = task
        save()
      }
    },
    async stop({ task }: { task: string }) {
      let pending = stopping.get(task)

      if (!pending) {
        pending = stop({ task })
        stopping.set(
          task,
          pending,
        )
      }

      try {
        await pending
      } finally {
        if (stopping.get(task) === pending) {
          stopping.delete(task)
        }
      }
    },
    // Restart stops agent leaders while their background tools keep running until permanent close.
    async sweep() {
      const left: Recorded[] = []

      for (const child of read({ path })) {
        const stillOwned = await verified(child)
          || (!child.preserveTools && await retained({ child }))

        if (!stillOwned) {
          continue
        }

        left.push(child)

        if (!child.preserveTools) {
          signalTree({
            pid: child.pid,
            signal: 'SIGKILL',
          })
          continue
        }

        try {
          process.kill(
            child.pid,
            'SIGKILL',
          )
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            throw error
          }
        }
      }

      const end = Date.now() + SWEEP_WAIT_MS

      const alive = async () => (await Promise.all(left.map(async child =>
        child.preserveTools ? await verified(child) : treeAlive({ pid: child.pid })))).some(Boolean)

      while (await alive()) {
        if (Date.now() > end) {
          const alive = left.filter(child => treeAlive({ pid: child.pid }))
          log({
            level: 'warn',
            operation: 'agent.sweep',
            count: alive.length,
            error: `leftover agents did not stop: ${alive.map(child => child.pid).join(', ')}`,
          })

          return false
        }

        await delay(SWEEP_POLL_MS)
      }

      const recorded = read({ path })

      for (const child of recorded) {
        if (!await retained({ child })) {
          continue
        }

        live.set(
          child.pid,
          child,
        )
      }

      // A durable write per Titan adds up across a server start, so an unchanged record is left as it is.
      if (live.size !== recorded.length) {
        save()
      }

      return true
    },
    spawned({ child }: { child: AgentProcess }) {
      const register = async () => {
        const pid = child.pid

        if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
          return
        }

        const start = await processStart({ pid })

        if (!start || child.exitCode !== null || child.signalCode !== null) {
          return
        }

        live.set(
          pid,
          {
            pid,
            start,
            task,
            preserveTools: true,
          },
        )
        save()

        const forgetExited = () => {
          if (!treeAlive({ pid })) {
            live.delete(pid)
            save()
          }
        }

        child.once(
          'exit',
          forgetExited,
        )
      }

      const pending = register()
      registrations.add(pending)
      const forgetRegistration = () => registrations.delete(pending)
      void pending.then(
        forgetRegistration,
        forgetRegistration,
      )

      return pending
    },
  }
}

// The separate agent host of earlier builds, if one outlived the switch to this build. SIGTERM lets it close
// its own agents, which it started in their own process groups.
export async function stopOldHost() {
  const path = join(
    othrysHome(),
    'native/owner.json',
  )
  let owner: unknown

  try {
    owner = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'

    if (!missing) {
      log({
        level: 'warn',
        operation: 'agent.stop-old-host',
        error,
      })
    }

    return
  }

  if (!recordedProcess({ value: owner })) {
    log({
      level: 'warn',
      operation: 'agent.stop-old-host',
      error: `Cannot verify the old agent host: ${path}`,
    })

    return
  }

  const recorded = owner as Recorded
  const host = {
    pid: recorded.pid,
    start: recorded.start,
    localTime: true,
  }

  if (!await verified(host)) {
    return
  }

  process.kill(
    host.pid,
    'SIGTERM',
  )

  for (const end = Date.now() + OLD_HOST_STOP_MS; await verified(host);) {
    if (Date.now() > end) {
      process.kill(
        host.pid,
        'SIGKILL',
      )

      return
    }

    await delay(100)
  }
}
