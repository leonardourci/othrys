export interface TitanLimit {
  titan: string
  name: string
  accounts?: string[]
  // settings.json could not be read since the start, so no account counts as taken away.
  unread?: true
  foreign?: {
    folder: string
    titans: string[]
  }
}

export const allowsAccount = ({
  limit,
  account,
}: {
  limit?: TitanLimit
  account: string
}): boolean => !limit?.accounts || limit.accounts.includes(account)
