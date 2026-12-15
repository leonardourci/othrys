import { readFileSync } from 'node:fs'
import { afterAll, expect, test } from 'vitest'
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

test(
  'a frozen event loop logs the JavaScript stack that held it',
  async () => {
    setLogMode({ mode: 'on' })
    openLogs()
    const watch = startFreezeWatch()

    try {
      await until({
        what: 'the freeze watch to start',
        check: async () => watch.ready ? true : undefined,
      })
      spinWithoutYielding()
      await until({
        what: 'the freeze line',
        check: async () => {
          await flushLogs()

          return freezeLines().at(0)
        },
      })
    } finally {
      watch.stop()
    }

    const lines = freezeLines()
    const [line] = lines

    expect(lines).toHaveLength(1)
    expect(line.level).toBe('warn')
    expect(line.ms).toBeGreaterThanOrEqual(1000)
    expect(line.stacks.length).toBeGreaterThan(0)
    expect(line.stacks[0].stack.join('\n')).toMatch(/spinWithoutYielding .*freeze-watch\.test\.ts:\d+/)
  },
)
