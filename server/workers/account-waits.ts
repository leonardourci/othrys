import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import type { TitanState } from '#core/model.ts'
import type { HostedQuota } from './provider.ts'
import { effectiveDispatch, loginFolder, type Account } from './dispatch-config.ts'
import type { PlanWindow } from './provider.ts'
import { accountWait, type AccountWait, type AccountProbe } from './quota-state.ts'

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
    waits: current.waits,
    account,
  })

  if (!saved && !quota.blocked) {
    return
  }

  const previous = saved?.until && Date.parse(saved.until) <= Date.parse(at) ? undefined : saved

  if (!quota.blocked && quota.until && Date.parse(quota.until) <= Date.parse(at)) {
    return
  }

  if (!quota.blocked && previous && quota.limit !== 'account' && previous.limit !== quota.limit) {
    return
  }

  current.probes = { ...current.probes }
  delete current.probes[account]

  if (!quota.blocked) {
    if (saved) {
      current.waits = { ...current.waits }
      delete current.waits[account]
      save({ current })
    }

    return
  }

  const futureReset = quota.until && Date.parse(quota.until) > Date.parse(at)
  let wait: AccountWait = {
    seenAt: previous?.seenAt ?? at,
    limit: quota.limit,
    ...(futureReset ? { until: quota.until } : {}),
  }

  if (previous && previous.limit !== quota.limit) {
    const keepPrevious = !previous.until
      || quota.until && Date.parse(previous.until) > Date.parse(quota.until)

    if (keepPrevious) {
      wait = previous
    }
  }

  current.waits = {
    ...current.waits,
    [account]: wait,
  }
  save({ current })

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
    const wait = accountWait({
      waits: current.waits,
      account: name,
    })
    const sameLogin = configured.provider === account.provider
      && loginFolder({ account: configured }) === loginFolder({ account })

    if (!wait || !sameLogin || Date.parse(wait.seenAt) > readAt) {
      continue
    }

    const matching = windows?.find(window =>
      window.label.toLowerCase() === wait.limit.toLowerCase())
    const windowAvailable = (matching || wait.limit === 'account' && windows?.length)
      && windows?.every(window => Number.isFinite(window.used) && window.used < 100
        && (!window.resetsAt || Date.parse(window.resetsAt) > readAt))

    if (available || windowAvailable) {
      observeAccountQuota({
        account: name,
        quota: {
          blocked: false,
          limit: 'account',
        },
      })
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
  titanId,
  task,
  input,
  request = input,
}: {
  account?: string
  titanId: string
  task: string
  input: string
  request?: string
}): boolean {
  const current = accounts()

  if (!account) {
    return false
  }

  const wait = accountWait({
    waits: current.waits,
    account,
  })

  if (!wait || wait.until || Object.hasOwn(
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
    observeAccountQuota({
      account,
      quota: {
        blocked: false,
        limit: 'account',
      },
    })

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
    const deadlines = Object.values(current.waits).flatMap(wait =>
      wait.until ? [Date.parse(wait.until)] : [])
    const next = Math.min(...deadlines)

    if (Number.isFinite(next)) {
      timer = setTimeout(
        () => {
          const now = Date.now()
          current.waits = Object.fromEntries(Object.entries(current.waits).filter(([
            , wait,
          ]) => !wait.until || Date.parse(wait.until) > now))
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
