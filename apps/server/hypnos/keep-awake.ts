import { log } from '#diagnostics/diagnostics.ts'
import { startMacInhibitor, type Inhibitor } from './keep-awake-mac.ts'

const RETRY_MS = 60_000

export interface KeepAwakeHost {
  platform?: NodeJS.Platform
  command?: string
  now?: () => number
  changed?: () => void
}

interface KeepAwakeState {
  state: 'inactive' | 'starting' | 'active' | 'unavailable' | 'failed'
  pid?: number
  reason?: string
}

export function createKeepAwake({
  platform = process.platform,
  command,
  now = () => performance.now(),
  changed = () => {},
}: KeepAwakeHost = {}) {
  const leases = new Set<string>()
  let child: Inhibitor | undefined
  let state: KeepAwakeState = { state: 'inactive' }
  let changes = Promise.resolve()
  let generation = 0
  let nextAttempt = 0

  const serialize = <T>({ run }: { run(): Promise<T> }): Promise<T> => {
    const result = changes.then(run)
    changes = result.then(
      () => undefined,
      () => undefined,
    )

    return result
  }

  const stop = async () => {
    generation++
    const owned = child
    child = undefined

    if (owned) {
      await owned.close()
    }

    state = { state: 'inactive' }
    nextAttempt = 0
    changed()
  }

  const start = async () => {
    nextAttempt = now() + RETRY_MS
    const attempt = ++generation
    state = { state: 'starting' }
    changed()

    try {
      child = await startMacInhibitor({
        command,
        exited: ({ code }) => {
          if (attempt !== generation || !leases.size) {
            return
          }

          state = {
            state: 'failed',
            reason: 'Idle-sleep protection stopped',
          }
          changed()
          log({
            level: 'warn',
            operation: 'hypnos.keep-awake',
            name: 'exit',
            exitCode: code ?? undefined,
          })
        },
      })
      state = child.running()
        ? {
          state: 'active',
          pid: child.pid,
        }
        : {
          state: 'failed',
          reason: 'Idle-sleep protection stopped',
        }
    } catch (error) {
      state = {
        state: 'failed',
        reason: 'Idle-sleep protection could not start',
      }
      log({
        level: 'warn',
        operation: 'hypnos.keep-awake',
        name: 'start',
        error,
      })
    }

    changed()
  }

  return {
    state: (): KeepAwakeState => ({ ...state }),
    acquire: ({ periodId }: { periodId: string }): Promise<KeepAwakeState> => serialize({
      run: async () => {
        const alreadyLeased = leases.size > 0
        leases.add(periodId)

        if (alreadyLeased) {
          return { ...state }
        }

        if (platform !== 'darwin') {
          state = {
            state: 'unavailable',
            reason: 'Not available on this computer',
          }
          changed()

          return { ...state }
        }

        await start()

        return { ...state }
      },
    }),
    retry: (): Promise<void> => serialize({
      run: async () => {
        if (leases.size && state.state === 'failed' && now() >= nextAttempt) {
          await start()
        }
      },
    }),
    release: ({ periodId }: { periodId: string }): Promise<void> => serialize({
      run: async () => {
        leases.delete(periodId)

        if (!leases.size) {
          await stop()
        }
      },
    }),
    close: (): Promise<void> => serialize({
      run: async () => {
        leases.clear()
        await stop()
      },
    }),
  }
}
