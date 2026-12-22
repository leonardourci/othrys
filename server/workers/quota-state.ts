import { knownHarness, PROVIDERS } from './providers.ts'

export interface AccountWait {
  seenAt: string
  until?: string
  limit: string
}

export interface AccountProbe {
  scope: string
  input: string
  request: string
}

export const accountWait = ({
  waits,
  account,
}: {
  waits?: Record<string, AccountWait>
  account?: string
}): AccountWait | undefined =>
  account && waits && Object.hasOwn(
    waits,
    account,
  ) ? waits[account] : undefined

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
  `quota:${account}:${wait.seenAt}`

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
