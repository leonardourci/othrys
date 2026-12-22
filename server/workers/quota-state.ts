import { knownHarness, PROVIDERS } from './providers.ts'

export interface AccountWait {
  seenAt: string
  until?: string
  limit: string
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
  const time = wait.until && new Date(wait.until).toLocaleTimeString(
    [],
    {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    },
  )

  return time ? `${name} is out until ${time}` : `${name} is out of quota`
}
