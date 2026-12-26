import { setTimeout as delay } from 'node:timers/promises'
import { log } from '#diagnostics/diagnostics.ts'

export const BACKGROUND_STOP_MS = 2000

export type BackgroundWork = Record<string, Promise<unknown> | undefined>

let leftRunning = false
export const workLeftRunning = (): boolean => leftRunning

export async function waitForWork({
  titanId,
  work,
  deadline,
}: {
  titanId?: string
  work: BackgroundWork
  deadline?: number
}): Promise<{ gaveUp: boolean }> {
  const left = new Set(Object.keys(work))
  const finished = Promise.all(Object.entries(work).map(async ([
    name,
    run,
  ]) => {
    try {
      await run
    } catch (error) {
      log({
        level: 'error',
        operation: titanId ? 'titan.close' : 'server.stop',
        titanId,
        name,
        error,
      })
    } finally {
      left.delete(name)
    }
  }))

  if (deadline === undefined) {
    await finished
  } else {
    await Promise.race([
      finished,
      delay(
        Math.max(
          0,
          deadline - Date.now(),
        ),
        undefined,
        { ref: false },
      ),
    ])
  }

  if (!left.size) {
    return { gaveUp: false }
  }

  leftRunning = true
  log({
    level: 'warn',
    operation: titanId ? 'titan.close' : 'server.stop',
    titanId,
    status: 'gave-up',
    name: [...left].join(', '),
  })

  return { gaveUp: true }
}
