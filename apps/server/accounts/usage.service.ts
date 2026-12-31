import { log } from '#diagnostics/diagnostics.ts'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { accountLabel } from './account-choice.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { effectiveDispatch, loginFolder, namedCandidates, type Account, type Harness } from './dispatch-config.ts'
import { readQuotaAxi, readQuotaAxiModels } from './quota-axi.ts'
import { installOrUpdateTool, readToolOffer, type ToolOffer } from './quota-tool.ts'
import { background } from '#app/background.ts'
import { loginStatus, piReady } from './login-status.ts'
import { storedLoginModels } from './model-catalog.ts'
import { keepReading, keepUsage, keptReading, keptUsage } from './quota-store.ts'
import { shortHome } from '#store/paths.ts'
import { accountView, type AccountUsage, type AccountView } from './account-view.ts'
import { USAGE_MS, type AccountReading } from './reading.ts'
import { queueSpend, type SpendJob } from './spend-ledger.ts'
import { turnUses } from './turn-uses.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { memoryOnlySession } from '#workers/session-attachments.ts'
import type { AgentSession } from '#workers/model.ts'
import type { Card } from '#tasks/model.ts'

export { accountView, type AccountUsage } from './account-view.ts'
export { USAGE_MS, type AccountReading, type EffectiveQuota, type ModelQuota, type QuotaWindow } from './reading.ts'

const MINUTE_MS = 60_000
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

const TOOL_CHECK_MS = 24 * 60 * MINUTE_MS

const kept = new Map<string, Kept>()
const listeners = new Set<() => void>()
let version = 0

export const accountsVersion = () => version

export const accountsChanged = () => {
  version++

  for (const changed of listeners) {
    changed()
  }
}

export function onAccountsChanged({ changed }: { changed(): void }): () => void {
  listeners.add(changed)

  return () => {
    listeners.delete(changed)
  }
}

let toolOffer: ToolOffer | undefined
let toolCheckedAt = -Infinity

export async function checkQuotaTool(): Promise<ToolOffer | undefined> {
  toolCheckedAt = Date.now()
  toolOffer = await readToolOffer()
  accountsChanged()

  return toolOffer
}

const quotaToolCheckDue = () => {
  const offerStillOpen = toolOffer !== undefined
  const dayPassed = Date.now() - toolCheckedAt > TOOL_CHECK_MS

  return offerStillOpen || dayPassed
}

export async function installOrUpdateQuotaTool(): Promise<void> {
  try {
    await installOrUpdateTool()
  } finally {
    await checkQuotaTool()
  }

  background({
    name: 'accounts read with the new quota tool',
    run: () => accountsUsage({ refresh: true }),
  })
}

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
          accountsChanged()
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
  const name = nameOf({ account })
  const candidates = namedCandidates({ dispatch: effectiveDispatch().dispatch })

  return [
    ...new Set(candidates.flatMap(candidate => candidate.harness === 'pi'
      && (!candidate.account || candidate.account === name) && candidate.model?.includes('/')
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

  if (await loginStatus({ account }) === 'signed-out') {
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

const storeName = ({ account }: { account: Account }) => nameOf({ account }) ?? `${account.provider}:default`

export async function forgetReadings(): Promise<void> {
  await Promise.allSettled([...kept.values()].map(entry => entry.pending))

  for (const watcher of followed.values()) {
    watcher.close()
  }

  followed.clear()
  kept.clear()
  accountsChanged()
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
    entry.readAt = reading.readAt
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

function entryFor({ account }: { account: Account }): Kept {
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

  return entry
}

function nextRead({
  entry,
  maxAgeMs,
}: {
  entry: Kept
  maxAgeMs: number
}): number {
  const now = Date.now()

  if (entry.until !== undefined && now < entry.until) {
    return entry.until
  }

  const clockMovedBack = entry.reading !== undefined && now < entry.reading.readAt

  if (maxAgeMs === 0 || clockMovedBack) {
    return 0
  }

  return entry.retryAt ?? (entry.readAt === undefined ? 0 : entry.readAt + maxAgeMs)
}

export async function readAccount({
  account,
  maxAgeMs,
}: {
  account: Account
  maxAgeMs: number
}): Promise<AccountReading> {
  const entry = entryFor({ account })

  if (entry.pending) {
    return entry.pending
  }

  if (entry.reading && Date.now() < nextRead({
    entry,
    maxAgeMs,
  })) {
    return entry.reading
  }

  entry.pending = read({
    account,
    entry,
    reuse: maxAgeMs > 0,
  }).finally(() => {
    entry.pending = undefined
    accountsChanged()
  })

  return entry.pending
}

export const readAccountModels = readQuotaAxiModels

export const lastReading = ({ account }: { account: Account }): AccountReading | undefined =>
  existsSync(loginFolder({ account })) ? entryFor({ account }).reading : signedOut()

async function readModelWindows({
  name,
  account,
  reading,
}: {
  name: string
  account: Account
  reading: AccountReading
}): Promise<void> {
  const login = {
    account: name,
    folder: loginFolder({ account }),
    provider: account.provider,
  }
  const saved = keptReading(login)
  const upToDate = saved && Date.parse(saved.readAt) >= reading.readAt

  if (reading.failed || !reading.effective || upToDate) {
    return
  }

  const read = await readAccountModels({
    account,
    reuse: true,
  })
  keepReading({
    ...login,
    reading: {
      auth: reading.auth,
      effective: reading.effective,
      windows: reading.windows,
      models: read?.models ?? saved?.models,
    },
    at: new Date(reading.readAt),
  })
}

const withLastNumbers = ({
  account,
  reading,
}: {
  account: Account
  reading?: AccountReading
}): AccountReading | undefined => {
  const { good } = entryFor({ account })
  const missed = reading?.failed && reading.auth !== 'signed-out'

  return missed && good ? {
    ...good,
    failed: true,
  } : reading
}

const signedOut = (): AccountReading => ({
  auth: 'signed-out',
  windows: [],
  readAt: Date.now(),
})

const readable = ({ account }: { account: Account }) => READABLE.includes(account.provider)

const usageOf = ({
  name,
  account,
}: {
  name: string
  account: Account
}): AccountUsage => ({
  name,
  label: accountLabel({
    name,
    account,
  }),
  provider: account.provider,
  folder: account.folder,
})

export async function accountsUsage({
  refresh = false,
}: { refresh?: boolean } = {}): Promise<AccountUsage[]> {
  if (quotaToolCheckDue()) {
    background({
      name: 'quota tool check',
      run: checkQuotaTool,
    })
  }

  const usages = await Promise.all(Object.entries(effectiveDispatch().accounts).map(async ([
    name,
    account,
  ]): Promise<AccountUsage> => {
    const usage = usageOf({
      name,
      account,
    })

    if (!readable({ account })) {
      return usage
    }

    if (!existsSync(loginFolder({ account }))) {
      usage.reading = signedOut()

      return usage
    }

    const reading = await readAccount({
      account,
      maxAgeMs: refresh ? 0 : USAGE_MS,
    })
    usage.reading = withLastNumbers({
      account,
      reading,
    })
    await readModelWindows({
      name,
      account,
      reading,
    })

    return usage
  }))
  accountsChanged()

  return usages
}

export const keptUsages = (): AccountUsage[] =>
  Object.entries(effectiveDispatch().accounts).map(([
    name,
    account,
  ]) => {
    const usage = usageOf({
      name,
      account,
    })

    if (readable({ account })) {
      usage.reading = withLastNumbers({
        account,
        reading: lastReading({ account }),
      })
    }

    return usage
  })

export interface PageAccount extends Omit<AccountView, 'state'> {
  state: AccountView['state'] | 'reading'
  dueAt?: number
  configuredFolder?: string
}

export interface PageAccounts {
  list: PageAccount[]
  toolOffer?: ToolOffer
  error?: string
}

const pageAccount = ({ usage }: { usage: AccountUsage }): PageAccount => {
  const account: Account = {
    provider: usage.provider,
    folder: usage.folder,
  }
  const view = {
    ...accountView({ usage }),
    folder: shortHome({ path: usage.folder }),
    configuredFolder: usage.folder,
  }

  if (!readable({ account })) {
    return view
  }

  if (!existsSync(loginFolder({ account }))) {
    return {
      ...view,
      dueAt: 0,
    }
  }

  return {
    ...view,
    state: usage.reading ? view.state : 'reading',
    dueAt: nextRead({
      entry: entryFor({ account }),
      maxAgeMs: USAGE_MS,
    }),
  }
}

let shownAccounts: {
  key: string
  accounts: PageAccounts
} | undefined

export function pageAccounts(): PageAccounts {
  const key = `${readSettingsFile().revision} ${version}`

  if (shownAccounts?.key === key) {
    return shownAccounts.accounts
  }

  let accounts: PageAccounts

  try {
    accounts = { list: keptUsages().map(usage => pageAccount({ usage })) }

    if (toolOffer) {
      accounts.toolOffer = toolOffer
    }
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    accounts = {
      list: [],
      error: error.message,
    }
  }

  shownAccounts = {
    key,
    accounts,
  }

  return accounts
}

const TURN_ENDS = new Set([
  'finished',
  'interrupted',
])

export function spendJob({
  event,
  state,
  session,
  titan,
  card,
}: {
  event: TitanEvent
  state: TitanState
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
    turn: {
      startedAt: session.turnStartedAt,
      endedAt: event.at,
      uses: turnUses({
        state,
        session,
        card,
      }),
    },
  }
}

export { queueSpend } from './spend-ledger.ts'
export { PERIODS, spentUsage } from './spent.ts'

// A turn still at work is left whole for its end, which knows what it was for.
function lastTurn({
  state,
  session,
  card,
}: {
  state: TitanState
  session: AgentSession
  card?: Card
}): SpendJob['turn'] {
  const working = (session.sessionActivity ?? session.activity) === 'working'

  if (working) {
    return {
      endedAt: session.turnStartedAt,
      uses: [],
    }
  }

  return {
    startedAt: session.turnStartedAt,
    uses: turnUses({
      state,
      session,
      card,
    }),
  }
}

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
        turn: lastTurn({
          state,
          session,
          card: task,
        }),
      },
    ]
  })

  queueSpend({ jobs })
}
