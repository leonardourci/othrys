export interface TitanLimit {
  titan: string
  name: string
  accounts?: string[]
  settingsUnreadSinceStart?: true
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
