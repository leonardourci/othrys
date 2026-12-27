import { Worker } from 'node:worker_threads'
import { log } from './diagnostics.ts'
import { SOURCE_CONDITIONS } from '#app/source-conditions.ts'
import { flushTotals } from '#store/flush.ts'
import type { FreezeMessage, FreezeWorkerData } from './freeze-worker.ts'

const WORKER = new URL(
  import.meta.url.endsWith('.ts') ? './freeze-worker.ts' : './freeze-worker.js',
  import.meta.url,
)

const HEARTBEAT_MS = 50

function logFreezeError({ error }: { error: unknown }) {
  log({
    level: 'warn',
    operation: 'loop.freeze.error',
    error,
  })
}

export function startFreezeWatch() {
  const beat = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const worker = new Worker(
    WORKER,
    {
      execArgv: SOURCE_CONDITIONS,
      workerData: {
        beat,
        flushTotals,
        pollMs: HEARTBEAT_MS,
      } satisfies FreezeWorkerData,
    },
  )
  const timer = setInterval(
    () => Atomics.add(
      beat,
      0,
      1,
    ),
    HEARTBEAT_MS,
  )

  let ready = false

  timer.unref()
  worker.on(
    'message',
    (message: FreezeMessage) => {
      if (message === 'ready') {
        ready = true

        return
      }

      if ('error' in message) {
        logFreezeError(message)

        return
      }

      log({
        level: 'warn',
        operation: 'loop.freeze',
        ms: message.blockedMs,
        ...message.used,
        stacks: message.stacks,
      })
    },
  )
  worker.unref()
  worker.on(
    'error',
    error => logFreezeError({ error }),
  )

  worker.once(
    'exit',
    () => clearInterval(timer),
  )

  return {
    get ready() {
      return ready
    },
    stop() {
      clearInterval(timer)
      worker.removeAllListeners('message')
      worker.terminate().catch((error: Error) => logFreezeError({ error }))
    },
  }
}
