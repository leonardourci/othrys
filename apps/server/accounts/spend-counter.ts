import { log } from '#diagnostics/diagnostics.ts'
import type { UsageReading } from '#agents/provider.ts'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { onSpendSaved, usesByTask } from './spend-ledger.ts'
import { spendFor, sessionReadings, type SpendInputs, type TaskSpend } from './task-spend.ts'

const COUNT_EVERY_MS = 2000

if (!isMainThread) {
  parentPort!.on(
    'message',
    (inputs: SpendInputs) => parentPort!.postMessage({
      spend: spendFor({
        inputs,
        uses: usesByTask(),
      }),
      readings: sessionReadings({ inputs }),
    }),
  )
}

type SpendResult = {
  spend: Record<string, TaskSpend>
  readings: Record<string, UsageReading>
}

// Counting reads transcripts, so it runs in a worker thread, off the server's event loop.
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

  const stopFollowing = onSpendSaved({ saved: count })

  return {
    count,
    close: async () => {
      closed = true
      stopFollowing()
      clearTimeout(next)
      await worker?.terminate()
      worker = undefined
    },
  }
}
