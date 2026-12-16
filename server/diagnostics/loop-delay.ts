import { monitorEventLoopDelay } from 'node:perf_hooks'
import { oneDecimal } from '#core/log-line.ts'

const TICK_MS = 1000
const RESOLUTION_MS = 10
const NS_PER_MS = 1e6
const HISTORY_SECONDS = 120

const ticks: {
  endedAt: number
  maxMs: number
}[] = []

let sampler: ReturnType<typeof createSampler> | undefined
let readers = 0

function createSampler() {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  const peakMs = () => Math.max(
    0,
    delay.max / NS_PER_MS - RESOLUTION_MS,
  )
  delay.enable()
  const timer = setInterval(
    () => {
      ticks.push({
        endedAt: Date.now(),
        maxMs: peakMs(),
      })

      if (ticks.length > HISTORY_SECONDS) {
        ticks.shift()
      }

      delay.reset()
    },
    TICK_MS,
  ).unref()

  return {
    peakMs,
    stop() {
      clearInterval(timer)
      delay.disable()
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
