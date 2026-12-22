import { readFileSync } from 'node:fs'
import { afterAll, expect, test, vi } from 'vitest'
import { loopPeakSince, startLoopDelayTicks } from '#diagnostics/loop-delay.ts'
import { closeLogs, flushLogs, openLogs, setLogMode } from '#core/diagnostics.ts'
import { startFreezeWatch } from '#diagnostics/freeze-watch.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { until } from './setup/until.ts'

const FREEZE_MS = 2500

afterAll(() => closeLogs())

const freezeLines = () => logFiles().flatMap(file => readFileSync(
  file.path,
  'utf8',
).trim()
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line)))
  .filter(line => line.operation === 'loop.freeze')

function spinWithoutYielding() {
  const until = performance.now() + FREEZE_MS

  while (performance.now() < until) {
    Math.sqrt(until)
  }
}

function spinAgainWithoutYielding() {
  spinWithoutYielding()
}

test(
  'a frozen event loop logs the JavaScript stack that held it',
  async () => {
    setLogMode({ mode: 'on' })
    openLogs()
    const watch = startFreezeWatch()
    vi.useFakeTimers({
      toFake: [
        'setInterval',
        'clearInterval',
      ],
    })
    const ticks = startLoopDelayTicks()

    try {
      await until({
        what: 'the freeze watch to start',
        check: async () => watch.ready ? true : undefined,
      })
      const at = Date.now()
      spinWithoutYielding()
      const spinning = await until({
        what: 'the freeze line with the blocking stack',
        check: async () => {
          await flushLogs()

          return freezeLines().find(freeze => freeze.stacks.some(
            ({ stack }: { stack: string[] }) => stack.some(frame => /spinWithoutYielding .*freeze-watch\.test\.ts:\d+/.test(frame)),
          ))
        },
      })
      expect(spinning.level).toBe('warn')
      expect(spinning.ms).toBeGreaterThanOrEqual(200)
      expect(spinning.stacks[0].afterMs).toBeGreaterThanOrEqual(200)
      expect(spinning.stacks[0].afterMs).toBeLessThan(1000)
      const peak = await until({
        what: 'the loop delay to record the freeze',
        check: () => {
          const recorded = loopPeakSince({ at })

          return recorded >= 200 ? recorded : undefined
        },
      })
      vi.advanceTimersByTime(1000)
      expect(loopPeakSince({ at })).toBe(peak)
      const afterFirstTick = Date.now() + 1
      expect(loopPeakSince({ at: afterFirstTick })).toBe(0)
      vi.advanceTimersByTime(119_000)
      expect(loopPeakSince({ at })).toBe(peak)
      vi.advanceTimersByTime(1000)
      expect(loopPeakSince({ at })).toBe(0)
    } finally {
      ticks.stop()
      vi.useRealTimers()
      watch.stop()
    }
  },
)

test(
  'the recorder logs the stack of a second freeze after the first one ended',
  async () => {
    setLogMode({ mode: 'on' })
    openLogs()
    const watch = startFreezeWatch()

    try {
      await until({
        what: 'the freeze watch to start',
        check: async () => watch.ready ? true : undefined,
      })
      const firstStart = Date.now()
      spinWithoutYielding()
      await until({
        what: 'the first freeze line',
        check: async () => {
          await flushLogs()

          return freezeLines().find(freeze => Date.parse(freeze.at) > firstStart)
        },
      })
      const secondStart = Date.now()
      spinAgainWithoutYielding()
      await until({
        what: 'the second freeze line with the blocking stack',
        check: async () => {
          await flushLogs()

          return freezeLines().find(freeze => Date.parse(freeze.at) > secondStart
            && freeze.stacks.some(
              ({ stack }: { stack: string[] }) => stack.some(frame => /spinAgainWithoutYielding .*freeze-watch\.test\.ts:\d+/.test(frame)),
            ))
        },
      })
    } finally {
      watch.stop()
    }
  },
)
