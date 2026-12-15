import { monitorEventLoopDelay } from 'node:perf_hooks'
import { oneDecimal } from '#core/log-line.ts'

const TICK_MS = 1000
const RESOLUTION_MS = 10
const NS_PER_MS = 1e6
// Two minutes of ticks, enough to cover a message from its send to its turn start.
const KEPT_TICKS = 120

const ticks: {
  at: number
  maxMs: number
}[] = []

export function startLoopDelayTicks() {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  delay.enable()
  const timer = setInterval(
    () => {
      ticks.push({
        at: Date.now(),
        maxMs: Math.max(
          0,
          delay.max / NS_PER_MS - RESOLUTION_MS,
        ),
      })

      if (ticks.length > KEPT_TICKS) {
        ticks.shift()
      }

      delay.reset()
    },
    TICK_MS,
  ).unref()

  return {
    stop() {
      clearInterval(timer)
      delay.disable()
    },
  }
}

// The worst event-loop delay in any one-second tick that overlaps the time since `at` (epoch ms).
export function loopPeakSince({ at }: { at: number }) {
  const peak = ticks.filter(tick => tick.at >= at).reduce(
    (
      worst,
      tick,
    ) => Math.max(
      worst,
      tick.maxMs,
    ),
    0,
  )

  return oneDecimal({ value: peak })
}
