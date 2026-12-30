import { openedNativeHome } from '#store/native-home.ts'
import { takeReadTotals } from '#store/event-log.ts'
import { takePushTotals } from './push-totals.ts'
import { getHeapSpaceStatistics } from 'node:v8'
import { performance, PerformanceObserver } from 'node:perf_hooks'
import { logFiles } from './log-files.ts'
import { background } from '#app/background.ts'
import { log } from './diagnostics.ts'
import { oneDecimal, SAMPLE_MS } from './log-line.ts'
import { logAgentMemory } from '#agents/agent-memory.ts'
import { sampleLoopDelay, startLoopDelayTicks } from './loop-delay.ts'

const US_PER_MS = 1000
const PERCENT = 100
// The loop's share of time keeps two decimals.
const SHARE_DECIMALS = 100

export function startProcessLines({ every = SAMPLE_MS }: { every?: number }) {
  const controller = new AbortController()
  const delay = sampleLoopDelay()
  const gc = {
    count: 0,
    ms: 0,
    maxMs: 0,
  }
  // eslint-disable-next-line othrys/object-params -- PerformanceObserver owns its callback signature.
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      gc.count += 1
      gc.ms += entry.duration
      gc.maxMs = Math.max(
        gc.maxMs,
        entry.duration,
      )
    }
  })
  let since = performance.now()
  let loop = performance.eventLoopUtilization()
  let cpu = process.cpuUsage()

  const ticks = startLoopDelayTicks()
  observer.observe({ entryTypes: ['gc'] })

  const sample = () => {
    const now = performance.now()
    const span = now - since
    const used = process.cpuUsage(cpu)
    const memory = process.memoryUsage()
    const large = getHeapSpaceStatistics().find(space => space.space_name === 'large_object_space')
    const loopShare = performance.eventLoopUtilization(loop).utilization

    log({
      operation: 'process',
      ms: span,
      // Percent of one core, so it can pass 100.
      cpuPercent: oneDecimal({ value: (used.user + used.system) / US_PER_MS / span * PERCENT }),
      loopUtilization: Math.round(loopShare * SHARE_DECIMALS) / SHARE_DECIMALS,
      loopDelayMs: oneDecimal({ value: delay.meanMs() }),
      loopDelayP99Ms: oneDecimal({ value: delay.p99Ms() }),
      loopDelayMaxMs: oneDecimal({ value: delay.maxMs() }),
      activeResources: process.getActiveResourcesInfo().length,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      heapLarge: large?.space_used_size,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
      gcCount: gc.count,
      gcMs: oneDecimal({ value: gc.ms }),
      gcMaxMs: oneDecimal({ value: gc.maxMs }),
      ...takeReadTotals(),
      ...takePushTotals(),
    })

    background({
      name: 'storage.sample',
      run: () => {
        const home = openedNativeHome()
        let stateBytes = 0

        for (const titan of home?.files.titans() ?? []) {
          const segments = home?.files.segments({ titan })

          if (!segments) {
            continue
          }

          stateBytes += segments.position.bytes

          for (const task of segments.tasks.values()) {
            stateBytes += task.position.bytes
          }
        }

        log({
          operation: 'storage',
          stateBytes,
          logBytes: logFiles().reduce(
            (
              sum,
              file,
            ) => sum + file.bytes,
            0,
          ),
        })
      },
    })

    background({
      name: 'agent.memory',
      run: () => logAgentMemory({ signal: controller.signal }),
    })

    since = now
    loop = performance.eventLoopUtilization()
    cpu = process.cpuUsage()
    delay.reset()
    gc.count = 0
    gc.ms = 0
    gc.maxMs = 0
  }

  const timer = setInterval(
    sample,
    every,
  ).unref()

  return {
    stop() {
      controller.abort()
      clearInterval(timer)
      ticks.stop()
      delay.stop()
      observer.disconnect()
    },
  }
}
