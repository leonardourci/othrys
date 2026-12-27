// Runs for: apps/server/diagnostics
import { readFileSync } from 'node:fs'
import { afterAll, expect, test } from 'vitest'
import { loopPeakSince, startLoopDelayTicks } from '#diagnostics/loop-delay.ts'
import { closeLogs, flushLogs, openLogs, setLogMode } from '#diagnostics/diagnostics.ts'
import { startFreezeWatch } from '#diagnostics/freeze-watch.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { until } from '../setup/until.ts'

const FREEZE_MS = 2500
const SHORT_FREEZE_MS = 500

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

function blockBriefly() {
  Atomics.wait(
    new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)),
    0,
    0,
    SHORT_FREEZE_MS,
  )
}

function spinAgainWithoutYielding() {
  spinWithoutYielding()
}

test(
  'a freeze of the event loop is logged with its length and the processor time used in it, and a long one with the JavaScript stack that held it',
  async () => {
    setLogMode({ mode: 'on' })
    openLogs()
    const watch = startFreezeWatch()
    const ticks = startLoopDelayTicks()

    try {
      await until({
        what: 'the freeze watch to start',
        check: async () => watch.ready ? true : undefined,
      })
      blockBriefly()
      const short = await until({
        what: 'the line of the short freeze',
        check: async () => {
          await flushLogs()

          return freezeLines()[0]
        },
      })
      expect(short.ms).toBeGreaterThanOrEqual(200)
      expect(short.stacks).toEqual([])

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
      expect(spinning.cpuMs / spinning.ms).toBeGreaterThan(short.cpuMs / short.ms)
      expect(spinning).toMatchObject({
        systemMs: expect.any(Number),
        pageIns: expect.any(Number),
        preemptions: expect.any(Number),
      })
      expect(spinning.level).toBe('warn')
      expect(spinning.ms).toBeGreaterThanOrEqual(200)
      expect(spinning.stacks[0].afterMs).toBeGreaterThanOrEqual(1000)
      await until({
        what: 'the loop delay to record the freeze',
        check: () => loopPeakSince({ at }) >= 200,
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
      ticks.stop()
      watch.stop()
    }
  },
)
