import type { PlanWindow } from '#workers/provider.ts'
import type { Account } from '#workers/dispatch-config.ts'

export interface EffectiveQuota {
  status?: string
  effectivePercentRemaining?: number
  runway?: {
    status?: string
    projectedExhaustedAt?: string
  }
  selection?: {
    status?: string
    spendPriority?: number
  }
}

export interface QuotaState {
  status?: string
  authStatus?: string
  stale?: boolean
}

export interface ModelQuota {
  provider: string
  id: string
  label?: string
  effective?: EffectiveQuota
  state?: QuotaState
}

export interface AccountReading {
  auth: 'usable' | 'signed-out' | 'unknown'
  plan?: string
  windows: PlanWindow[]
  effective?: EffectiveQuota
  readAt: number
  failed?: true
}

export type ReadAccount = ({ account }: { account: Account }) => Promise<AccountReading>
