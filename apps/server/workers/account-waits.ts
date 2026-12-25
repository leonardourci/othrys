import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import type { TitanState } from '#core/model.ts'
import type { AccountReading } from '#usage/reading.ts'
import type { HostedQuota, PlanWindow } from './provider.ts'
import { keptUsage } from './quota-store.ts'
import { effectiveDispatch, loginFolder, type Account } from './dispatch-config.ts'
import { accountWait, quotaLimits, quotaLimitApplies, quotaModelFamily, type QuotaLimitWait, type AccountWait, type AccountProbe } from './quota-state.ts'

interface AccountState {
  file?: string
  waits: Record<string, AccountWait>
  probes: Record<string, AccountProbe>
  listeners: Set<() => void>
}

const homes = new Map<string, AccountState>()
const MAX_TIMER_MS = 2_147_483_647
const MISSING_FILE = 'missing'
const accountsPath = () => join(
  othrysHome(),
  'accounts.json',
)

function accounts(): AccountState {
  const home = othrysHome()
  let current = homes.get(home)

  if (!current) {
    current = {
      waits: {},
      probes: {},
      listeners: new Set(),
    }
    homes.set(
      home,
      current,
    )
  }

  const file = fileVersion()

  if (file !== current.file) {
    const text = file === MISSING_FILE ? '{}' : readFileSync(
      accountsPath(),
      'utf8',
    )
    current.waits = JSON.parse(text) as Record<string, AccountWait>
    current.file = file
  }

  return current
}

function fileVersion(): string {
  const stat = statSync(
    accountsPath(),
    { throwIfNoEntry: false },
  )

  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : MISSING_FILE
}

function save({ current }: { current: AccountState }): void {
  replaceFile({
    path: accountsPath(),
    text: `${JSON.stringify(current.waits)}\n`,
  })
  current.file = fileVersion()

  for (const changed of current.listeners) {
    changed()
  }
}

function combineLimits({limits}: {limits:QuotaLimitWait[]}): AccountWait | undefined {
  const ordered = limits.toSorted((
    left,
    right,
  ) => {
    if (!left.until) {
      return right.until ? -1 : 0
    }

    if (!right.until) {
      return 1
    }

    return Date.parse(right.until)-Date.parse(left.until)
  })
  const [
    first,
    ...additionalLimits
  ] = ordered

  if (!first || !additionalLimits.length) {
    return first
  }

  return {
    ...first,
    additionalLimits,
  }
}

function saveLimits({
  current,
  account,
  limits,
}: {
  current:AccountState
  account:string
  limits:QuotaLimitWait[]
}): void {
  const combined = combineLimits({limits})
  current.waits = {...current.waits}

  if (combined) {
    current.waits[account] = combined
  } else {
    delete current.waits[account]
  }

  save({current})
}

const ACCOUNT_WINDOWS = [
  'session',
  'week',
]

function exhaustedReset({
  limit,
  windows = [],
  at,
}: {
  limit: string
  windows?: PlanWindow[]
  at: string
}): string | undefined {
  const labels = limit === 'account' ? ACCOUNT_WINDOWS : [limit.toLowerCase()]
  const resets = windows
    .filter(window => window.used >= 100 && labels.includes(window.label.toLowerCase()))
    .map(window => Date.parse(window.resetsAt ?? ''))
    .filter(Number.isFinite)
  const last = Math.max(...resets)

  return Number.isFinite(last) && last > Date.parse(at) ? new Date(last).toISOString() : undefined
}

function lastWindows({ account }: { account: string }): PlanWindow[] | undefined {
  const configured = effectiveDispatch().accounts[account]

  return configured && keptUsage({
    account,
    folder: loginFolder({ account: configured }),
    provider: configured.provider,
  })?.good?.windows
}

export function observeAccountQuota({
  account,
  quota,
  at = new Date().toISOString(),
}: {
  account: string
  quota: Omit<HostedQuota, 'type'>
  at?: string
}): AccountWait | undefined {
  const current = accounts()
  const saved = accountWait({
    waits:current.waits,
    account,
  })

  if (!saved && !quota.blocked) {
    return
  }

  if (!quota.blocked && quota.until && Date.parse(quota.until) <= Date.parse(at)) {
    return
  }

  const limits = quotaLimits({wait:saved}).filter(wait =>
    !wait.until || Date.parse(wait.until)>Date.parse(at))
  const previous = limits.find(wait => wait.limit === quota.limit)
  const remaining = limits.filter(wait => !quota.blocked && quota.limit === 'account'
    ? !!quotaModelFamily({limit:wait.limit}) : wait.limit !== quota.limit)

  if (!quota.blocked && remaining.length === limits.length) {
    return
  }

  current.probes = {...current.probes}
  delete current.probes[account]

  if (!quota.blocked) {
    saveLimits({
      current,
      account,
      limits:remaining,
    })

    return
  }

  const futureReset = quota.until && Date.parse(quota.until)>Date.parse(at)
  const until = futureReset ? quota.until : exhaustedReset({
    limit: quota.limit,
    windows: lastWindows({ account }),
    at,
  })
  const wait: QuotaLimitWait = {
    seenAt: previous?.seenAt ?? at,
    limit: quota.limit,
    ...(until ? {until} : {}),
  }
  saveLimits({
    current,
    account,
    limits:[
      ...remaining,
      wait,
    ],
  })

  return wait
}

export function observeAccountReading({
  account,
  reading,
}: {
  account: Account
  reading: AccountReading
}): void {
  const current = accounts()
  const {
    windows,
    readAt,
  } = reading
  const available = (reading.effective?.effectivePercentRemaining ?? 0) > 0

  for (const [
    name,
    configured,
  ] of Object.entries(effectiveDispatch().accounts)) {
    const sameLogin = configured.provider === account.provider
      && loginFolder({account:configured}) === loginFolder({account})

    if (!sameLogin) {
      continue
    }

    for (const wait of quotaLimits({
      wait:accountWait({
        waits:current.waits,
        account:name,
      }),
    })) {
      if (Date.parse(wait.seenAt)>readAt) {
        continue
      }

      const matching = windows.find(window =>
        window.label.toLowerCase()===wait.limit.toLowerCase())
      let relevant: PlanWindow[] | undefined = windows

      if (wait.limit !== 'account') {
        relevant = matching ? [matching] : undefined
      }

      const windowAvailable = relevant?.length && relevant.every(window =>
        Number.isFinite(window.used) && window.used<100
        && (!window.resetsAt || Date.parse(window.resetsAt)>readAt))
      const accountAvailable = available && !quotaModelFamily({limit:wait.limit})

      if (accountAvailable || windowAvailable) {
        observeAccountQuota({
          account:name,
          quota:{
            blocked:false,
            limit:wait.limit,
          },
        })
        continue
      }

      const until = wait.until ? undefined : exhaustedReset({
        limit:wait.limit,
        windows,
        at:new Date().toISOString(),
      })

      if (until) {
        saveLimits({
          current,
          account:name,
          limits:quotaLimits({wait:current.waits[name]}).map(saved =>
            saved.limit === wait.limit ? {
              ...saved,
              until,
            } : saved),
        })
      }
    }
  }
}

export function accountOut({
  account,
  model,
}: {
  account: string
  model?: string
}): boolean {
  const wait = accountWait({
    waits: accounts().waits,
    account,
    model,
  })

  return !!wait && (!wait.until || Date.parse(wait.until) > Date.now())
}

export function withAccountWaits({ state }: { state: TitanState }): TitanState {
  const current = accounts()

  if (state.accountWaits === current.waits && state.accountProbes === current.probes) {
    return state
  }

  return {
    ...state,
    accountWaits: current.waits,
    accountProbes: current.probes,
  }
}

export function probeAccountQuota({
  account,
  model,
  titanId,
  task,
  input,
  request = input,
}: {
  account?: string
  model?: string
  titanId: string
  task: string
  input: string
  request?: string
}): boolean {
  const current = accounts()

  if (!account) {
    return false
  }

  const limits = quotaLimits({
    wait:accountWait({
      waits:current.waits,
      account,
    }),
  }).filter(wait =>
    quotaLimitApplies({
      limit:wait.limit,
      model,
    }) && (!wait.until || Date.parse(wait.until)>Date.now()))

  if (!limits.length || limits.some(wait => wait.until) || Object.hasOwn(
    current.probes,
    account,
  )) {
    return false
  }

  current.probes = {
    ...current.probes,
    [account]: {
      scope: `${titanId}:${task}`,
      input,
      request,
      limits:limits.map(wait => wait.limit),
    },
  }

  for (const changed of current.listeners) {
    changed()
  }

  return true
}

export function finishQuotaProbe({
  account,
  completed,
  titanId,
  task,
  request,
}: {
  account?: string
  completed: boolean
  titanId: string
  task: string
  request?: string
}): void {
  const current = accounts()

  const probe = account && current.probes[account]

  if (!account || !probe || probe.scope !== `${titanId}:${task}` || probe.request !== request) {
    return
  }

  if (completed) {
    for (const limit of probe.limits ?? ['account']) {
      observeAccountQuota({
        account,
        quota:{
          blocked:false,
          limit,
        },
      })
    }

    return
  }

  current.probes = { ...current.probes }
  delete current.probes[account]

  for (const changed of current.listeners) {
    changed()
  }
}

export function watchAccountQuota({ changed }: { changed(): void }): () => void {
  const current = accounts()
  let timer: ReturnType<typeof setTimeout> | undefined

  const arm = () => {
    clearTimeout(timer)
    const deadlines = Object.values(current.waits).flatMap(wait => quotaLimits({wait}))
      .flatMap(wait => wait.until ? [Date.parse(wait.until)] : [])
    const next = Math.min(...deadlines)

    if (Number.isFinite(next)) {
      timer = setTimeout(
        () => {
          const now = Date.now()
          current.waits = Object.fromEntries(Object.entries(current.waits).flatMap(([
            account,
            wait,
          ]) => {
            const remaining = quotaLimits({wait}).filter(limit =>
              !limit.until || Date.parse(limit.until)>now)
            const next = combineLimits({limits:remaining})

            return next ? [
              [
                account,
                next,
              ],
            ] : []
          }))
          save({ current })
        },
        Math.min(
          Math.max(
            0,
            next - Date.now(),
          ),
          MAX_TIMER_MS,
        ),
      ).unref()
    }

    changed()
  }

  current.listeners.add(arm)
  arm()

  return () => {
    clearTimeout(timer)
    current.listeners.delete(arm)

    if (!current.listeners.size) {
      current.probes = {}
    }
  }
}
