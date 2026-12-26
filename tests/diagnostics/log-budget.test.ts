// Runs for: apps/server/diagnostics
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { closeLogs, flushLogs, log, openLogs, setLogBudget } from '#diagnostics/diagnostics.ts'
import { cleanLogs, logFiles } from '#diagnostics/log-files.ts'

const OLDER_LOG_BYTES = 4000
const EXTRA_BUDGET_BYTES = 6000
const INFO_SLACK_BYTES = 1000
const STORM_LINES = 100
const RESTORED_BUDGET_BYTES = 500 * 1024 * 1024

afterAll(async () => {
  await flushLogs()
  closeLogs()
})

function lines() {
  return logFiles().flatMap(file => readFileSync(
    file.path,
    'utf8',
  ).trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line)))
}

test(
  'the folder budget stops info, reserves errors and reports refused lines',
  async () => {
    openLogs()
    log({ operation: 'budget.start' })
    await flushLogs()
    const today = logFiles().at(-1)!
    const olderPath = join(
      today.path,
      '..',
      '2026-01-01.jsonl',
    )
    writeFileSync(
      olderPath,
      '{}'.padEnd(OLDER_LOG_BYTES - 1) + '\n',
    )
    const budget = today.bytes + EXTRA_BUDGET_BYTES
    const currentLogBudget = budget - OLDER_LOG_BYTES
    cleanLogs({
      days: 10000,
      maxBytes: budget,
    })
    const stderr = vi.spyOn(
      console,
      'error',
    ).mockImplementation(() => {})

    try {
      for (let index = 0; index < STORM_LINES; index += 1) {
        log({
          operation: 'info.storm',
          name: String(index),
        })
      }

      await flushLogs()
      const infoBytes = logFiles().at(-1)!.bytes
      expect(infoBytes).toBeLessThanOrEqual(currentLogBudget + INFO_SLACK_BYTES)
      expect(lines().filter(line => line.operation === 'logs.full')).toHaveLength(1)
      expect(lines().filter(line => line.operation === 'info.storm').length).toBeLessThan(STORM_LINES)

      for (let index = 0; index < STORM_LINES; index += 1) {
        log({
          operation: 'failure.storm',
          level: 'error',
          error: new Error(`failure ${index}`),
        })
      }

      await flushLogs()
      const errors = lines().filter(line => line.operation === 'failure.storm')
      expect(errors.length).toBeGreaterThan(0)
      expect(errors.length).toBeLessThan(STORM_LINES)
      const errorBytes = logFiles().at(-1)!.bytes
      expect(errorBytes).toBeGreaterThan(currentLogBudget)
      expect(errorBytes).toBeLessThanOrEqual(currentLogBudget * 2)
      setLogBudget({})
      const stderrLines = stderr.mock.calls.map(([text]) => JSON.parse(text))
      expect(stderrLines).toContainEqual(expect.objectContaining({
        operation: 'logs.dropped',
        operationId: expect.any(String),
        count: expect.any(Number),
      }))
      const dropped = stderrLines.find(line => line.operation === 'logs.dropped')
      expect(dropped.count).toBeGreaterThan(0)
      expect(lines().filter(line => line.operation === 'info.storm').length
        + errors.length + dropped.count).toBeGreaterThanOrEqual(STORM_LINES * 2)
    } finally {
      stderr.mockRestore()
      rmSync(
        olderPath,
        { force: true },
      )
      setLogBudget({ maxBytes: RESTORED_BUDGET_BYTES })
    }
  },
)
