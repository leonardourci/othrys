import { setTimeout as delay } from 'node:timers/promises'
import { log } from './diagnostics.ts'

export type BackgroundWork = Record<string, Promise<unknown> | undefined>

export async function waitForWork({
  titanId,
  work,
  deadline,
}: {
  titanId: string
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
        operation: 'titan.close',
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

  log({
    level: 'warn',
    operation: 'titan.close',
    titanId,
    status: 'gave-up',
    name: [...left].join(', '),
  })

  return { gaveUp: true }
}
