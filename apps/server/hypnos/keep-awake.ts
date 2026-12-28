import { log } from '#diagnostics/diagnostics.ts'
import { startMacInhibitor, type Inhibitor } from './keep-awake-mac.ts'

export interface KeepAwakeHost {
  platform?: NodeJS.Platform
  command?: string
}
interface KeepAwakeState {
  state: 'inactive' | 'starting' | 'active' | 'unavailable' | 'failed'
  pid?: number
  reason?: string
}

export function createKeepAwake({
  platform = process.platform,
  command,
}: KeepAwakeHost = {}) {
  const leases = new Set<string>()
  let child: Inhibitor | undefined
  let state: KeepAwakeState = { state: 'inactive' }
  let changes = Promise.resolve()
  let generation = 0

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
  }

  return {
    state: (): KeepAwakeState => ({ ...state }),
    acquire: ({ nightId }: { nightId: string }): Promise<KeepAwakeState> => serialize({
      run: async () => {
        const alreadyLeased = leases.size > 0
        leases.add(nightId)

        if (alreadyLeased) {
          return { ...state }
        }

        if (platform !== 'darwin') {
          state = {
            state: 'unavailable',
            reason: 'Not available on this computer',
          }

          return { ...state }
        }

        const attempt = ++generation
        state = { state: 'starting' }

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

        return { ...state }
      },
    }),
    release: ({ nightId }: { nightId: string }): Promise<void> => serialize({
      run: async () => {
        leases.delete(nightId)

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
