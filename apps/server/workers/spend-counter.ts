import { log } from '#core/diagnostics.ts'
import type { UsageReading } from './provider.ts'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { spendFor, sessionReadings, type SpendInputs, type TaskSpend } from './task-spend.ts'

const COUNT_EVERY_MS = 2000

if (!isMainThread) {
  parentPort!.on(
    'message',
    (inputs: SpendInputs) => parentPort!.postMessage({
      spend: spendFor({ inputs }),
      readings: sessionReadings({ inputs }),
    }),
  )
}

type SpendResult = {
  spend: Record<string, TaskSpend>
  readings: Record<string, UsageReading>
}

// Counting reads transcripts, so it runs in a worker thread, off the server's event loop.
// Gathering its inputs goes over the Titan's saved events on the server's own thread, so asking sooner than
// COUNT_EVERY_MS after the last start, or during a count, leads to one more count on the inputs of that later moment.
export function spendCounter({
  inputs,
  onSpend,
}: {
  inputs(): SpendInputs
  onSpend({
    spend,
    readings,
  }: SpendResult): void
}) {
  let worker: Worker | undefined
  let busy = false
  let again = false
  let closed = false
  let lastStart = -Infinity
  let next: ReturnType<typeof setTimeout> | undefined

  const finish = () => {
    busy = false

    if (again) {
      again = false
      count()
    }
  }

  const start = () => {
    const thread = new Worker(new URL(import.meta.url))
    thread.unref()
    thread.on(
      'message',
      (result: SpendResult) => {
        if (!closed) {
          onSpend(result)
        }

        finish()
      },
    )
    // A crashed count starts a fresh worker next time.
    thread.on(
      'error',
      (error: Error) => {
        log({
          level: 'error',
          operation: 'spend.count',
          error,
        })

        if (worker === thread) {
          worker = undefined
        }

        finish()
      },
    )

    return thread
  }

  function count() {
    if (closed) {
      return
    }

    if (busy) {
      again = true

      return
    }

    const wait = lastStart + COUNT_EVERY_MS - performance.now()

    if (wait > 0) {
      next ??= setTimeout(
        () => {
          next = undefined
          count()
        },
        wait,
      )

      return
    }

    busy = true
    lastStart = performance.now()

    try {
      worker ??= start()
      worker.postMessage(inputs())
    } catch (error) {
      log({
        level: 'error',
        operation: 'spend.count',
        error,
      })
      busy = false
    }
  }

  return {
    count,
    close: async () => {
      closed = true
      clearTimeout(next)
      await worker?.terminate()
      worker = undefined
    },
  }
}
