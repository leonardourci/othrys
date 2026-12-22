import { knownHarness, PROVIDERS } from './providers.ts'

export interface QuotaLimitWait {
  seenAt: string
  until?: string
  limit: string
}

export interface AccountWait extends QuotaLimitWait {
  additionalLimits?: QuotaLimitWait[]
}

export function quotaLimits({wait}: {wait?:AccountWait}): QuotaLimitWait[] {
  if (!wait) {
    return []
  }

  const {
    additionalLimits,
    ...first
  } = wait

  return [
    first,
    ...additionalLimits ?? [],
  ]
}

export function quotaLimitApplies({
  limit,
  model,
}: {
  limit:string
  model?:string
}): boolean {
  const family = quotaModelFamily({limit})

  return !family || !model || model.toLowerCase().includes(family.toLowerCase())
}

export interface AccountProbe {
  scope: string
  input: string
  request: string
  limits: string[]
}

export const quotaModelFamily = ({limit}: {limit:string}): string | undefined =>
  /^(Opus|Sonnet) week$/i.exec(limit)?.[1]

export function accountWait({
  waits,
  account,
  model,
}: {
  waits?: Record<string, AccountWait>
  account?: string
  model?: string
}): AccountWait | undefined {
  const wait = account && waits && Object.hasOwn(
    waits,
    account,
  ) ? waits[account] : undefined

  if (!wait) {
    return
  }

  if (!model) {
    return wait
  }

  return quotaLimits({wait}).find(wait => quotaLimitApplies({
    limit:wait.limit,
    model,
  }))
}

export function quotaResetTime({
  at,
  now=Date.now(),
  weekday=false,
}: {
  at:string
  now?:number
  weekday?:boolean
}): string {
  const reset = new Date(at)
  const includeDay = weekday || reset.toDateString() !== new Date(now).toDateString()

  return reset.toLocaleString(
    [],
    {
      ...(includeDay ? {weekday:'long'} : {}),
      hour:'2-digit',
      minute:'2-digit',
      hour12:false,
    },
  )
}

export const quotaWaitId = ({
  account,
  wait,
}: {
  account: string
  wait: AccountWait
}) =>
  `quota:${account}:${wait.seenAt}:${encodeURIComponent(wait.limit)}`

export function quotaReason({
  account,
  wait,
  provider,
}: {
  account: string
  wait: AccountWait
  provider?: string
}): string {
  const harness = knownHarness({ name: provider ?? account.split(':')[0] })
  const name = harness ? PROVIDERS[harness].usageName : account
  const time = wait.until && quotaResetTime({at:wait.until})

  return time ? `${name} is out until ${time}` : `${name} is out of quota`
}
