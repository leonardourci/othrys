import { log } from '#core/diagnostics.ts'
import { loginFolder, type Account } from '#workers/dispatch-config.ts'
import { readQuotaAxi } from './quota-axi.ts'
import type { AccountReading } from './reading.ts'

const MINUTE_MS = 60_000
// After the first failed read of an account nobody reads it again for 5 minutes, then 10, 20 and 30.
const RETRY_MS = [
  5,
  10,
  20,
  30,
].map(minutes => minutes * MINUTE_MS)

interface Kept {
  // The latest answer, a failed one included, and when the latest good one was read.
  reading?: AccountReading
  readAt?: number
  failures: number
  retryAt?: number
  pending?: Promise<AccountReading>
}

const kept = new Map<string, Kept>()

const keyOf = ({ account }: { account: Account }) =>
  `${account.provider}\n${loginFolder({ account })}\n${process.env.QUOTA_AXI_SNAPSHOT ?? ''}`

async function read({
  account,
  entry,
}: {
  account: Account
  entry: Kept
}): Promise<AccountReading> {
  const reading = await readQuotaAxi({ account })
  const now = Date.now()
  entry.reading = reading

  if (!reading.failed) {
    entry.readAt = now
    entry.failures = 0
    entry.retryAt = undefined

    return reading
  }

  entry.failures++
  entry.retryAt = now + RETRY_MS[Math.min(
    entry.failures,
    RETRY_MS.length,
  ) - 1]!
  log({
    level: 'warn',
    operation: 'usage.read',
    error: new Error(`${account.provider} login ${loginFolder({ account })} gave no quota reading; next read after ${new Date(entry.retryAt).toISOString()}`),
  })

  return reading
}

// One reading per account, shared by dispatch, the composer and the usage window.
// maxAgeMs is how old a kept reading the caller accepts; 0 always reads, but never alongside a read already running.
// A failed read is repeated only after its backoff, except by a caller that accepts no age at all.
export async function readAccount({
  account,
  maxAgeMs,
}: {
  account: Account
  maxAgeMs: number
}): Promise<AccountReading> {
  const key = keyOf({ account })
  const entry = kept.get(key) ?? { failures: 0 }
  kept.set(
    key,
    entry,
  )

  if (entry.pending) {
    return entry.pending
  }

  const now = Date.now()
  const fresh = !entry.reading?.failed && entry.readAt !== undefined && now - entry.readAt < maxAgeMs
  const waiting = maxAgeMs > 0 && entry.retryAt !== undefined && now < entry.retryAt

  if ((fresh || waiting) && entry.reading) {
    return entry.reading
  }

  entry.pending = read({
    account,
    entry,
  }).finally(() => {
    entry.pending = undefined
  })

  return entry.pending
}
