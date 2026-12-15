import { Worker } from 'node:worker_threads'
import { log } from '#core/diagnostics.ts'
import { SOURCE_CONDITIONS } from '#core/source-conditions.ts'
import type { FreezeMessage, FreezeWorkerData } from './freeze-worker.ts'

const WORKER = new URL(
  import.meta.url.endsWith('.ts') ? './freeze-worker.ts' : './freeze-worker.js',
  import.meta.url,
)

// The main thread bumps a counter this often; the worker reads it as the server's heartbeat.
const BEAT_MS = 100
// A heartbeat this old means the event loop is frozen, the same stall /health would miss.
const THRESHOLD_MS = 1000
const POLL_MS = 100
// A pause the main thread does not answer in this time is dropped.
const PAUSE_WAIT_MS = 2000
const MAX_STACKS = 10
const MAX_FRAMES = 12
const PATH_SEGMENTS = 3

// Logs the main thread's JavaScript stack, from a worker thread, each second the event loop stays frozen. The
// worker reads a heartbeat the main thread keeps, so it keeps working while the main thread is stuck.
export function startFreezeWatch() {
  const beat = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const worker = new Worker(
    WORKER,
    {
      execArgv: SOURCE_CONDITIONS,
      workerData: {
        beat,
        thresholdMs: THRESHOLD_MS,
        pollMs: POLL_MS,
        pauseWaitMs: PAUSE_WAIT_MS,
        maxStacks: MAX_STACKS,
        maxFrames: MAX_FRAMES,
        pathSegments: PATH_SEGMENTS,
      } satisfies FreezeWorkerData,
    },
  )
  const timer = setInterval(
    () => Atomics.add(
      beat,
      0,
      1,
    ),
    BEAT_MS,
  )

  timer.unref()
  worker.unref()
  worker.on(
    'message',
    ({
      blockedMs,
      stacks,
    }: FreezeMessage) => log({
      level: 'warn',
      operation: 'loop.freeze',
      ms: blockedMs,
      stacks,
    }),
  )
  worker.on(
    'error',
    error => log({
      level: 'warn',
      operation: 'loop.freeze.error',
      error,
    }),
  )

  return {
    stop() {
      clearInterval(timer)
      worker.terminate().catch((error: Error) => log({
        level: 'warn',
        operation: 'loop.freeze.error',
        error,
      }))
    },
  }
}
