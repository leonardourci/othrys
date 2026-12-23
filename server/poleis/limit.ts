export interface PolisLimit {
  polis: string
  folder?: string
  accounts?: string[]
  nameable?: string[]
}

export const inPolis = ({
  limit,
  account,
}: {
  limit?: PolisLimit
  account: string
}): boolean => !limit?.accounts
  || limit.accounts.includes(account)
  || Boolean(limit.nameable?.includes(account))
