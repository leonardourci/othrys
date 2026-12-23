import { log } from '#core/diagnostics.ts'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { accountLabel, harnessOrder } from '#workers/account-choice.ts'
import { effectiveDispatch, loginFolder, namedCandidates, type Account, type Harness } from '#workers/dispatch-config.ts'
import { readQuotaAxi, readQuotaAxiModels } from './quota-axi.ts'
import { loginStatus, piReady } from './login-status.ts'
import { storedLoginModels } from '#workers/model-catalog.ts'
import { keepUsage, keptUsage } from '#workers/quota-store.ts'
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
  loginVersion?: number
  good?: AccountReading
  until?: number
  seeded?: true
}

const kept = new Map<string, Kept>()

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
          entry.loginVersion = (entry.loginVersion ?? 0) + 1
          entry.readAt = undefined
          entry.retryAt = undefined
          entry.failures = 0
        }
      },
    )
    watcher.on(
      'error',
      error => {
        log({
          level: 'warn',
          operation: 'usage.watch',
          name: nameOf({ account }),
          error,
        })
        watcher.close()
        followed.delete(key)
      },
    )
    watcher.unref()
    followed.set(
      key,
      watcher,
    )
  } catch (error) {
    log({
      level: 'warn',
      operation: 'usage.watch',
      name: nameOf({ account }),
      error,
    })
  }
}

function piProviders({ account }: { account: Account }): string[] {
  const effective = effectiveDispatch()
  const { dispatch } = effective
  const name = nameOf({ account })
  const candidates = namedCandidates({ dispatch })
  const { order } = harnessOrder({
    effective,
    harness: 'pi',
  })

  return [
    ...new Set(candidates.flatMap(candidate => candidate.harness === 'pi'
      && (candidate.account ? candidate.account === name : [
        ...order,
        ...Object.values(dispatch.projects).flatMap(project => project.pi ?? []),
      ].includes(name ?? '')) && candidate.model?.includes('/')
      ? [candidate.model.split('/')[0]!] : [])),
  ]
}

async function anyListedReady({ account }: { account: Account }): Promise<boolean | undefined> {
  const providers = [
    ...new Set(storedLoginModels({
      harness: 'pi',
      folder: loginFolder({ account }),
    }).flatMap(model => model.includes('/') ? [model.split('/')[0]!] : [])),
  ]
  const answers = await Promise.all(providers.map(provider => piReady({
    account,
    providers: [provider],
  })))

  if (answers.includes(true)) {
    return true
  }

  return answers.includes(false) ? false : undefined
}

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
  }) : await anyListedReady({ account })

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

function seed({
  account,
  entry,
}: {
  account: Account
  entry: Kept
}): void {
  entry.seeded = true
  let stored: ReturnType<typeof keptUsage> | undefined

  try {
    stored = keptUsage({
      account: storeName({ account }),
      folder: loginFolder({ account }),
      provider: account.provider,
    })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'usage.store',
      name: nameOf({ account }),
      error,
    })
  }

  if (!stored) {
    return
  }

  entry.good = stored.good
  const until = stored.retryAfter ? Date.parse(stored.retryAfter) : Number.NaN

  if (until > Date.now()) {
    entry.until = until
    entry.reading = {
      ...stored.good ?? {
        auth: 'unknown',
        windows: [],
        readAt: Date.now(),
      },
      retryAfter: stored.retryAfter,
    }
  } else if (stored.good) {
    entry.reading = stored.good
    entry.readAt = stored.good.readAt
  }
}

function store({
  account,
  entry,
  retryAfter,
}: {
  account: Account
  entry: Kept
  retryAfter?: string
}): void {
  // A reading still never refuses a start, so a store that cannot be written only loses what a restart would remember.
  try {
    keepUsage({
      account: storeName({ account }),
      folder: loginFolder({ account }),
      provider: account.provider,
      ...(entry.good ? { good: entry.good } : {}),
      ...(retryAfter ? { retryAfter } : {}),
    })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'usage.store',
      name: nameOf({ account }),
      error,
    })
  }
}

// A default login dispatch makes up has no registered name, so it is kept under its harness's default name.
const storeName = ({ account }: { account: Account }) => nameOf({ account }) ?? `${account.provider}:default`

// A server starts with no readings in memory, as a fresh process does, so a restart goes by what the store kept.
export function forgetReadings(): void {
  for (const watcher of followed.values()) {
    watcher.close()
  }

  followed.clear()
  kept.clear()
}

const keyOf = ({ account }: { account: Account }) =>
  `${account.provider}\n${loginFolder({ account })}\n${process.env.QUOTA_AXI_SNAPSHOT ?? ''}`

async function read({
  account,
  entry,
  reuse,
}: {
  account: Account
  entry: Kept
  reuse: boolean
}): Promise<AccountReading> {
  const loginVersion = entry.loginVersion
  const reading = account.provider === 'pi' ? await readPi({ account }) : await readQuotaAxi({
    account,
    reuse,
  })

  if (reading.failed && !reading.retryAfter && account.provider !== 'pi' && await loginStatus({ account }) === 'signed-out') {
    reading.auth = 'signed-out'
  }

  const now = Date.now()
  const until = reading.retryAfter ? Date.parse(reading.retryAfter) : Number.NaN

  if (until > now) {
    entry.until = until
    entry.readAt = undefined
    entry.reading = entry.good ? {
      ...entry.good,
      retryAfter: reading.retryAfter,
    } : reading
    store({
      account,
      entry,
      retryAfter: reading.retryAfter,
    })
    log({
      level: 'warn',
      operation: 'usage.read',
      name: nameOf({ account }),
      error: new Error(`${account.provider} login ${loginFolder({ account })} is rate limited; next read after ${reading.retryAfter}`),
    })

    return entry.reading
  }

  if (entry.loginVersion !== loginVersion) {
    return reading
  }

  entry.reading = reading

  if (!reading.failed && reading.auth !== 'signed-out') {
    entry.readAt = now
    entry.failures = 0
    entry.retryAt = undefined

    if (reading.windows.length || reading.effective?.effectivePercentRemaining !== undefined) {
      entry.good = reading
    }

    store({
      account,
      entry,
    })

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

  if (!entry.seeded) {
    seed({
      account,
      entry,
    })
  }

  if (entry.pending) {
    return entry.pending
  }

  const now = Date.now()

  if (entry.until !== undefined && now < entry.until && entry.reading) {
    return entry.reading
  }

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
    reuse: maxAgeMs > 0,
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
