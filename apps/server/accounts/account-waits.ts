import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import type { TitanState } from '#store/model.ts'
import type { HostedQuota } from '#agents/provider.ts'
import { accountTryKey, accountWait, quotaLimits, quotaLimitApplies, quotaModelFamily, type QuotaLimitWait, type AccountWait, type AccountTry } from './quota-state.ts'

const FIRST_TRY_MS = 5 * 60_000
const LONGEST_GAP_MS = 60 * 60_000

interface AccountState {
  file?: string
  waits: Record<string, AccountWait>
  tries: Record<string, AccountTry>
  triedAt: Map<string, number>
  hasRoom: Set<string>
  tryNow: Set<string>
  listeners: Set<() => void>
}

const homes = new Map<string, AccountState>()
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
      tries: {},
      triedAt: new Map(),
      hasRoom: new Set(),
      tryNow: new Set(),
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

function announce({ current }: { current: AccountState }): void {
  for (const changed of current.listeners) {
    changed()
  }
}

function lastTriedAt({
  current,
  account,
}: {
  current: AccountState
  account: string
}): number {
  return current.triedAt.get(account) ?? Math.max(
    0,
    ...refusedAt({
      current,
      account,
    }),
  )
}

function refusedAt({
  current,
  account,
}: {
  current: AccountState
  account: string
}): number[] {
  const limits = quotaLimits({ wait: current.waits[account] })

  return limits.map(limit => Date.parse(limit.seenAt))
}

function save({ current }: { current: AccountState }): void {
  replaceFile({
    path: accountsPath(),
    text: `${JSON.stringify(current.waits)}\n`,
  })
  current.file = fileVersion()
  announce({ current })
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

  if (!quota.blocked) {
    saveLimits({
      current,
      account,
      limits:remaining,
    })

    return
  }

  current.triedAt.set(
    account,
    Date.now(),
  )
  current.tryNow.delete(account)
  const futureReset = quota.until && Date.parse(quota.until)>Date.parse(at)
  const until = futureReset ? quota.until : undefined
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

  if (state.accountWaits === current.waits && state.accountTries === current.tries) {
    return state
  }

  return {
    ...state,
    accountWaits: current.waits,
    accountTries: current.tries,
  }
}

export function tryAccount({
  account,
  model,
  titanId,
  task,
  inputs = [],
}: {
  account?: string
  model?: string
  titanId: string
  task: string
  inputs?: string[]
}): boolean {
  if (!account || !accountOut({
    account,
    model,
  })) {
    return false
  }

  const current = accounts()
  const key = accountTryKey({
    account,
    titanId,
    task,
  })
  const tried = current.tries[key]?.inputs ?? []
  current.tries = {
    ...current.tries,
    [key]: {
      inputs: [
        ...tried,
        ...inputs,
      ],
    },
  }
  current.triedAt.set(
    account,
    Date.now(),
  )
  current.tryNow.delete(account)
  announce({ current })

  return true
}

export const accountsOut = (): string[] => Object.keys(accounts().waits)

// KEEP: an account can refuse while its readings show room all along, so only a change to room starts a try.
export function noteRoom({
  account,
  hasRoom,
  readAt,
}: {
  account: string
  hasRoom: boolean
  readAt: number
}): void {
  const current = accounts()

  if (!hasRoom) {
    current.hasRoom.delete(account)

    return
  }

  const roomIsNew = !current.hasRoom.has(account)
  current.hasRoom.add(account)

  if (roomIsNew) {
    const limits = quotaLimits({ wait: current.waits[account] })
    const remaining = limits.filter(wait => quotaModelFamily({ limit: wait.limit })
      || Date.parse(wait.seenAt) >= readAt)

    if (remaining.length !== limits.length) {
      saveLimits({
        current,
        account,
        limits: remaining,
      })
    }

    tryAgainNow({ account })
  }
}

export function tryAgainNow({ account }: { account: string }): void {
  const current = accounts()

  if (current.waits[account]) {
    current.tryNow.add(account)
    announce({ current })
  }
}

// KEEP: the time since the first refusal gives the gap to the next try: 5 minutes, then 10, 20, 40 and at most an hour.
export function quietTryDue({ account }: { account: string }): boolean {
  const current = accounts()

  if (current.tryNow.has(account)) {
    return true
  }

  const triedAt = lastTriedAt({
    current,
    account,
  })
  const outFor = triedAt - Math.min(
    triedAt,
    ...refusedAt({
      current,
      account,
    }),
  )
  const gap = Math.min(
    outFor + FIRST_TRY_MS,
    LONGEST_GAP_MS,
  )

  return Date.now() - triedAt >= gap
}

export function quietlyTryAccount({ ...input }: Parameters<typeof tryAccount>[0]): boolean {
  return input.account !== undefined && quietTryDue({ account: input.account }) && tryAccount(input)
}

export function endAccountTry({
  account,
  titanId,
  task,
}: {
  account?: string
  titanId: string
  task: string
}): void {
  const current = accounts()
  const key = account && accountTryKey({
    account,
    titanId,
    task,
  })

  if (!key || !Object.hasOwn(
    current.tries,
    key,
  )) {
    return
  }

  current.tries = Object.fromEntries(Object.entries(current.tries).filter(([name]) => name !== key))
  announce({ current })
}

export function accountAnswered({
  account,
  model,
  turnStartedAt,
}: {
  account?: string
  model?: string
  turnStartedAt: number
}): void {
  const current = accounts()
  const wait = account && current.waits[account]

  if (!wait) {
    return
  }

  const beganBeforeLastRefusal = turnStartedAt < lastTriedAt({
    current,
    account,
  })

  if (beganBeforeLastRefusal) {
    return
  }

  for (const { limit } of quotaLimits({ wait })) {
    const answersLimit = !quotaModelFamily({ limit }) || model && quotaLimitApplies({
      limit,
      model,
    })

    if (answersLimit) {
      observeAccountQuota({
        account,
        quota: {
          blocked: false,
          limit,
        },
      })
    }
  }
}

export function watchAccountQuota({ changed }: { changed(): void }): () => void {
  const current = accounts()
  let timer: ReturnType<typeof setTimeout> | undefined

  const dropPassedWaits = () => {
    const now = Date.now()
    const waits = Object.entries(current.waits).flatMap(([
      account,
      wait,
    ]) => {
      const limits = quotaLimits({ wait })
      const next = combineLimits({
        limits: limits.filter(limit => !limit.until || Date.parse(limit.until) > now),
      })

      return next ? [
        [
          account,
          next,
        ] as const,
      ] : []
    })
    current.waits = Object.fromEntries(waits)
    save({ current })
  }

  const arm = () => {
    clearTimeout(timer)
    const limits = Object.values(current.waits).flatMap(wait => quotaLimits({ wait }))

    if (limits.length) {
      const resets = limits.flatMap(limit => limit.until ? [Date.parse(limit.until)] : [])
      const nextReset = Math.min(...resets)
      const delay = Math.min(
        Math.max(
          0,
          nextReset - Date.now(),
        ),
        FIRST_TRY_MS,
      )
      timer = setTimeout(
        () => nextReset <= Date.now() ? dropPassedWaits() : arm(),
        delay,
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
      current.tries = {}
      current.triedAt.clear()
      current.hasRoom.clear()
      current.tryNow.clear()
    }
  }
}
