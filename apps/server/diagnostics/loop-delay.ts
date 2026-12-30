import { createHistogram } from 'node:perf_hooks'
import { oneDecimal } from './log-line.ts'

const TICK_MS = 1000
const RESOLUTION_MS = 20
const P99 = 99
const NS_PER_MS = 1e6
const HISTORY_SECONDS = 120

const ticks: {
  endedAt: number
  maxMs: number
}[] = []

let sampler: ReturnType<typeof createSampler> | undefined
let readers = 0

// KEEP: monitorEventLoopDelay forgets its last sample on reset, so a stop that ends or starts around the reset is never recorded.
export function sampleLoopDelay() {
  const histogram = createHistogram()
  let last = performance.now()
  const timer = setInterval(
    () => {
      const now = performance.now()
      // KEEP: record throws below 1, and a throw in a timer would stop the server.
      histogram.record(Math.max(
        1,
        Math.round((now - last) * NS_PER_MS),
      ))
      last = now
    },
    RESOLUTION_MS,
  ).unref()

  // A sample is the time between two firings, so the interval itself is taken off; one that fired a little early reads as no delay.
  const pastInterval = ({ ns }: { ns: number }) => Math.max(
    0,
    ns / NS_PER_MS - RESOLUTION_MS,
  )

  return {
    meanMs: () => pastInterval({ ns: histogram.mean }),
    p99Ms: () => pastInterval({ ns: histogram.percentile(P99) }),
    maxMs: () => pastInterval({ ns: histogram.max }),
    reset: () => histogram.reset(),
    stop: () => clearInterval(timer),
  }
}

function createSampler() {
  const delay = sampleLoopDelay()
  const timer = setInterval(
    () => {
      ticks.push({
        endedAt: Date.now(),
        maxMs: delay.maxMs(),
      })

      if (ticks.length > HISTORY_SECONDS) {
        ticks.shift()
      }

      delay.reset()
    },
    TICK_MS,
  ).unref()

  return {
    peakMs: delay.maxMs,
    stop() {
      clearInterval(timer)
      delay.stop()
      ticks.length = 0
    },
  }
}

export function startLoopDelayTicks() {
  if (!sampler) {
    sampler = createSampler()
  }

  readers += 1
  let stopped = false

  return {
    stop() {
      if (stopped) {
        return
      }

      stopped = true
      readers -= 1

      if (!readers) {
        sampler?.stop()
        sampler = undefined
      }
    },
  }
}

export function loopPeakSince({ at }: { at: number }) {
  let peak = sampler?.peakMs() ?? 0

  for (const tick of ticks) {
    if (tick.endedAt >= at) {
      peak = Math.max(
        peak,
        tick.maxMs,
      )
    }
  }

  return oneDecimal({ value: peak })
}
