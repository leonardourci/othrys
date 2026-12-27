import { fdatasyncSync, fsyncSync } from 'node:fs'

const US_PER_MS = 1000
const TIME_US = 0
const COUNT = 1
const TOTALS_BYTES = 2 * BigInt64Array.BYTES_PER_ELEMENT

// KEEP: shared memory, so the thread that watches for stops can read the totals while the main thread is blocked in a flush.
export const flushTotals = new BigInt64Array(new SharedArrayBuffer(TOTALS_BYTES))

export function flushFile({
  fd,
  dataOnly = false,
}: {
  fd: number
  dataOnly?: boolean
}): void {
  const started = performance.now()

  try {
    if (dataOnly) {
      fdatasyncSync(fd)
    } else {
      fsyncSync(fd)
    }
  } finally {
    Atomics.add(
      flushTotals,
      TIME_US,
      BigInt(Math.round((performance.now() - started) * US_PER_MS)),
    )
    Atomics.add(
      flushTotals,
      COUNT,
      1n,
    )
  }
}

export const readFlushes = ({ totals }: { totals: BigInt64Array }) => ({
  us: Number(Atomics.load(
    totals,
    TIME_US,
  )),
  count: Number(Atomics.load(
    totals,
    COUNT,
  )),
})
