export interface PolisLimit {
  polis: string
  folder?: string
  accounts?: string[]
  // While poleis come from the older settings: what a start may still name, as before poleis.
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
