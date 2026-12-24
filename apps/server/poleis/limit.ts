export interface PolisLimit {
  polis: string
  folder?: string
  accounts?: string[]
  warning?: string
}

export const inPolis = ({
  limit,
  account,
}: {
  limit?: PolisLimit
  account: string
}): boolean => !limit?.accounts || limit.accounts.includes(account)
