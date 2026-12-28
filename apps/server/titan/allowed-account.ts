export interface TitanLimit {
  titan: string
  name: string
  accounts?: string[]
  // Set only for a folder that is not this Titan's but others'.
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
