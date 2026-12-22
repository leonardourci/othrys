import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import type { TitanState } from '#core/model.ts'
import type { HostedQuota, PlanWindow } from './provider.ts'
import { effectiveDispatch, loginFolder, type Account } from './dispatch-config.ts'
import { accountWait, quotaLimits, quotaLimitApplies, quotaModelFamily, type QuotaLimitWait, type AccountWait, type AccountProbe } from './quota-state.ts'

interface AccountState {
  text?: string
  waits: Record<string, AccountWait>
  probes: Record<string, AccountProbe>
  listeners: Set<() => void>
}

const homes = new Map<string, AccountState>()
const MAX_TIMER_MS = 2_147_483_647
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

  let text = '{}'

  try {
    text = readFileSync(
      accountsPath(),
      'utf8',
    )
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }

  if (text !== current.text) {
    const parsed = JSON.parse(text) as Record<string, AccountWait>
    current.waits = parsed
    current.text = text
  }

  return current
}

function save({ current }: { current: AccountState }): void {
  const text = `${JSON.stringify(current.waits)}\n`
  replaceFile({
    path: accountsPath(),
    text,
  })
  current.text = text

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
  const wait: QuotaLimitWait = {
    seenAt: previous?.seenAt ?? at,
    limit: quota.limit,
    ...(futureReset ? {until:quota.until} : {}),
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

export function observeAvailableUsage({
  account,
  windows,
  available = false,
  readAt,
}: {
  account: Account
  windows?: PlanWindow[]
  available?: boolean
  readAt: number
}): void {
  const current = accounts()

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

      const matching = windows?.find(window =>
        window.label.toLowerCase()===wait.limit.toLowerCase())
      let relevant = windows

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
      }
    }
  }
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
