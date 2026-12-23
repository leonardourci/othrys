import { log } from '#core/diagnostics.ts'
import { existsSync } from 'node:fs'
import { accountLabel } from '#workers/account-choice.ts'
import { effectiveDispatch, loginFolder, type Account, type Harness } from '#workers/dispatch-config.ts'
import { readQuotaAxi, readQuotaAxiModels } from './quota-axi.ts'
import type { AccountReading } from './reading.ts'
import { queueSpend, type SpendJob } from './spend-ledger.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { memoryOnlySession } from '#workers/session-attachments.ts'
import type { AgentSession } from '#workers/model.ts'
import type { Card } from '#tasks/model.ts'

export type { AccountReading, EffectiveQuota, ModelQuota } from './reading.ts'

const MINUTE_MS = 60_000
export const USAGE_MS = 5 * MINUTE_MS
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
  const fresh = entry.retryAt === undefined && age !== undefined && age >= 0 && age < maxAgeMs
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

export const readAccountModels = readQuotaAxiModels

export interface AccountUsage {
  name: string
  label: string
  provider: Harness
  folder: string
  reading?: AccountReading
}

export async function accountsUsage({
  refresh = false,
}: { refresh?: boolean } = {}): Promise<AccountUsage[]> {
  return Promise.all(Object.entries(effectiveDispatch().accounts).map(async ([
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
}

const TURN_ENDS = new Set([
  'finished',
  'interrupted',
])

// The ledger job for a turn record that ends a turn; the Titan's own turns have no card.
export function spendJob({
  event,
  session,
  titan,
  card,
}: {
  event: TitanEvent
  session: AgentSession
  titan: string
  card?: Card
}): SpendJob | undefined {
  const transcriptPath = session.agent.transcriptPath

  if (event.type !== 'session.observed' || !TURN_ENDS.has(String(event.data.fields.activity)) || !transcriptPath) {
    return undefined
  }

  return {
    titan,
    ...(card ? { task: card.id } : {}),
    ...(card?.project ? { project: card.project } : {}),
    session: session.id,
    provider: session.agent.provider,
    ...(session.agent.account ? { account: session.agent.account } : {}),
    transcriptPath,
  }
}

export { queueSpend, readLedger, type SpendLine } from './spend-ledger.ts'

// At startup, counts what every saved session spent since its last ledger line: turns that
// ended while the server was off, and on a home without a ledger every transcript once.
export function catchUpSpend({
  titan,
  state,
}: {
  titan: string
  state: TitanState
}): void {
  const jobs = Object.values(state.sessions ?? {}).flatMap(session => {
    const transcriptPath = session.agent.transcriptPath

    if (!transcriptPath || memoryOnlySession({
      state,
      session,
    })) {
      return []
    }

    const card = state.cards[session.taskId ?? session.originCardId]
    const task = card && card.id !== TITAN_CARD ? card : undefined

    return [
      {
        titan,
        ...(task ? { task: task.id } : {}),
        ...(task?.project ? { project: task.project } : {}),
        session: session.id,
        provider: session.agent.provider,
        ...(session.agent.account ? { account: session.agent.account } : {}),
        transcriptPath,
      },
    ]
  })

  queueSpend({ jobs })
}
