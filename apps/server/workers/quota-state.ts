import type { TitanState } from '#core/model.ts'

const SESSION_HOURS = 5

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

export interface AccountTry {
  inputs: string[]
}

export const accountTryKey = ({
  account,
  titanId,
  task,
}: {
  account: string
  titanId?: string
  task: string
}) => `${account}|${titanId}:${task}`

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

export const quotaResetTime = ({ at }: { at: string }): string => new Date(at).toISOString()
  .replace(
    /:\d{2}\.\d{3}Z$/,
    'Z',
  )

export const quotaWaitId = ({
  account,
  wait,
}: {
  account: string
  wait: AccountWait
}) =>
  `quota:${account}:${wait.seenAt}:${encodeURIComponent(wait.limit)}`

export const RUNS_OUT_ID_PREFIX = 'quota-runs-out:'

export const runsOutNote = ({ note: { id } }: { note: { id: string } }): boolean =>
  id.startsWith(RUNS_OUT_ID_PREFIX)

export const windowWords = ({ window }: { window: string }): string =>
  window === 'session' ? `the ${SESSION_HOURS} hours` : `the ${window}`

function limitName({ limit }: { limit: string }): string {
  if (limit === 'session') {
    return `${SESSION_HOURS}-hour limit`
  }

  if (limit === 'account') {
    return 'quota'
  }

  const hours = /^(\d+)h$/.exec(limit)?.[1]

  return hours ? `${hours}-hour limit` : limit
}

export function quotaLeft({
  account,
  labels,
  limit,
  left,
  resetsAt,
}: {
  account: string
  labels: TitanState['accountLabels']
  limit: string
  left: number
  resetsAt?: string
}): string {
  const label = labels?.[account] ?? account
  const resets = resetsAt ? ` (resets ${quotaResetTime({ at: resetsAt })})` : ''

  return `${label} has ${left}% left of its ${limitName({ limit })}${resets}`
}

export const quotaReason = ({
  account,
  labels,
  wait,
}: {
  account: string
  labels: TitanState['accountLabels']
  wait: AccountWait
}): string => {
  const resets = wait.until ? ` (resets ${quotaResetTime({ at: wait.until })})` : ''

  return `${labels?.[account] ?? account} refused the last try, its ${limitName({ limit: wait.limit })} is used up${resets}`
}
