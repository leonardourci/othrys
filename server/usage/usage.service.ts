import { log } from '#core/diagnostics.ts'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { accountLabel } from '#workers/account-choice.ts'
import { effectiveDispatch, loginFolder, type Account, type Harness } from '#workers/dispatch-config.ts'
import { readQuotaAxi, readQuotaAxiModels } from './quota-axi.ts'
import { loginStatus, piReady } from './login-status.ts'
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
  'pi',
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

// The file each harness keeps its login in, when it is not in the Keychain.
const LOGIN_FILES: Partial<Record<Harness, string>> = {
  claude: '.credentials.json',
  codex: 'auth.json',
  pi: 'auth.json',
}
const followed = new Map<string, FSWatcher>()

const nameOf = ({ account }: { account: Account }) => Object.entries(effectiveDispatch().accounts)
  .find(([
    ,
    item,
  ]) => item.provider === account.provider
    && loginFolder({ account: item }) === loginFolder({ account }))?.[0]

// A login that changes is read again on the next ask instead of keeping an old answer through its backoff.
function followLogin({
  key,
  account,
}: {
  key: string
  account: Account
}) {
  const file = LOGIN_FILES[account.provider]
  const folder = loginFolder({ account })

  if (!file || followed.has(key) || !existsSync(folder)) {
    return
  }

  try {
    const watcher = watch(
      folder,
      (
        _,
        name,
      ) => {
        const entry = kept.get(key)

        if (name === file && entry) {
          entry.readAt = undefined
          entry.retryAt = undefined
          entry.failures = 0
        }
      },
    )
    watcher.on(
      'error',
      () => {
        watcher.close()
        followed.delete(key)
      },
    )
    watcher.unref()
    followed.set(
      key,
      watcher,
    )
  } catch {
    // A folder that cannot be watched keeps the read-again-after-backoff answer.
  }
}

// The model providers a Pi account runs, from every dispatch candidate on it.
function piProviders({ account }: { account: Account }): string[] {
  const { dispatch } = effectiveDispatch()
  const name = nameOf({ account })
  const candidates = [
    ...dispatch.default,
    ...Object.values(dispatch.rules).flatMap(rule => rule.candidates),
    ...Object.values(dispatch.levels ?? {}).flatMap(level => level?.models ?? []),
  ]

  return [
    ...new Set(candidates.flatMap(candidate => candidate.harness === 'pi'
      && (candidate.account ?? dispatch.workers.pi?.[0]) === name && candidate.model?.includes('/')
      ? [candidate.model.split('/')[0]!] : [])),
  ]
}

// Pi has no plan to read: it is ready when every provider its models use is signed in. pi auth check would create
// auth.json in an empty folder, so a folder without one is read as needing sign-in without running anything.
async function readPi({ account }: { account: Account }): Promise<AccountReading> {
  const readAt = Date.now()
  const providers = piProviders({ account })

  if (!existsSync(join(
    loginFolder({ account }),
    'auth.json',
  ))) {
    return {
      auth: 'signed-out',
      windows: [],
      readAt,
    }
  }

  const ready = providers.length ? await piReady({
    account,
    providers,
  }) : undefined

  return ready === undefined ? {
    auth: 'unknown',
    windows: [],
    readAt,
    failed: true,
  } : {
    auth: ready ? 'usable' : 'signed-out',
    windows: [],
    readAt,
  }
}

const keyOf = ({ account }: { account: Account }) =>
  `${account.provider}\n${loginFolder({ account })}\n${process.env.QUOTA_AXI_SNAPSHOT ?? ''}`

async function read({
  account,
  entry,
}: {
  account: Account
  entry: Kept
}): Promise<AccountReading> {
  const reading = account.provider === 'pi' ? await readPi({ account }) : await readQuotaAxi({ account })

  // Signed out only when the harness's own CLI says so, asked only after a read that gave no answer.
  if (reading.failed && account.provider !== 'pi' && await loginStatus({ account }) === 'signed-out') {
    reading.auth = 'signed-out'
  }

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
    name: nameOf({ account }),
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
  followLogin({
    key,
    account,
  })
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
  const waiting = maxAgeMs > 0 && entry.retryAt !== undefined && entry.reading !== undefined
    && now >= entry.reading.readAt && now < entry.retryAt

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
  const activity = event.type === 'session.observed' && 'fields' in event.data ? event.data.fields.activity : undefined

  if (!TURN_ENDS.has(String(activity)) || !transcriptPath) {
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
    turnEnd: true,
  }
}

export { queueSpend } from './spend-ledger.ts'
export { PERIODS, spentUsage } from './spent.ts'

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
