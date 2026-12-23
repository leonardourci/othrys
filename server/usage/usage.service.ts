import { log } from '#core/diagnostics.ts'
import { existsSync } from 'node:fs'
import { accountLabel } from '#workers/account-choice.ts'
import { effectiveDispatch, loginFolder, type Account, type Harness } from '#workers/dispatch-config.ts'
import { readQuotaAxi, readQuotaAxiModels } from './quota-axi.ts'
import type { AccountReading } from './reading.ts'

export type { AccountReading, EffectiveQuota, ModelQuota } from './reading.ts'

const MINUTE_MS = 60_000
// How old a reading the composer and the usage window accept.
export const USAGE_MS = 5 * MINUTE_MS
// quota-axi reads these harnesses' logins; Pi has no plan to read.
const READABLE: Harness[] = [
  'claude',
  'codex',
]
const RETRY_MS = [
  5,
  10,
  20,
  30,
].map(minutes => minutes * MINUTE_MS)

interface Kept {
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

  // A signed-out login cannot change by itself, so it waits like a failed read.
  if (!reading.failed && reading.auth !== 'signed-out') {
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
  const outcome = reading.failed ? 'gave no quota reading' : 'is signed out'
  const next = new Date(entry.retryAt).toISOString()
  log({
    level: 'warn',
    operation: 'usage.read',
    error: new Error(`${account.provider} login ${loginFolder({ account })} ${outcome}; next read after ${next}`),
  })

  return reading
}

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
  const age = entry.readAt === undefined ? undefined : now - entry.readAt
  const fresh = entry.retryAt === undefined && age !== undefined && age < maxAgeMs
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

// Dispatch's per-model rows for an account, read afresh each time.
export const readAccountModels = readQuotaAxiModels

export interface AccountUsage {
  name: string
  label: string
  provider: Harness
  folder: string
  // Absent for a harness quota-axi cannot read.
  reading?: AccountReading
  // The order dispatch tries the account in: known spend priority first, then the settings order.
  pick?: number
}

// Every registered account with its shared reading, for the usage window and `othrys usage`.
export async function accountsUsage({
  refresh = false,
}: { refresh?: boolean } = {}): Promise<AccountUsage[]> {
  const accounts = await Promise.all(Object.entries(effectiveDispatch().accounts).map(async ([
    name,
    account,
  ]): Promise<AccountUsage> => {
    const usage: AccountUsage = {
      name,
      label: accountLabel({
        name,
        account,
      }),
      provider: account.provider,
      folder: account.folder,
    }

    if (!READABLE.includes(account.provider)) {
      return usage
    }

    usage.reading = existsSync(loginFolder({ account })) ? await readAccount({
      account,
      maxAgeMs: refresh ? 0 : USAGE_MS,
    }) : {
      auth: 'signed-out',
      windows: [],
      readAt: Date.now(),
    }

    return usage
  }))
  const priority = ({ usage }: { usage: AccountUsage }) =>
    usage.reading?.effective?.selection?.spendPriority
  const pickable = accounts.filter(usage => usage.reading?.auth === 'usable').sort((
    a,
    b,
  ) => {
    const first = priority({ usage: a })
    const second = priority({ usage: b })

    if (first === second) {
      return 0
    }

    if (first === undefined || second === undefined) {
      return first === undefined ? 1 : -1
    }

    return second - first
  })

  pickable.forEach((
    usage,
    index,
  ) => {
    usage.pick = index + 1
  })

  return accounts
}
