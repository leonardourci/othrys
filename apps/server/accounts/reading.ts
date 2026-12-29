import type { PlanWindow } from '#agents/provider.ts'
import type { Account } from './dispatch-config.ts'

export const USAGE_MS = 5 * 60_000

export interface QuotaWindow extends PlanWindow {
  id?: string
  forModel?: true
  timeLeft?: number
  hours?: number
  perHour?: number
  emptyAt?: string
}

export interface EffectiveQuota {
  status?: string
  effectivePercentRemaining?: number
  boundedBy?: string[]
  selection?: {
    status?: string
    spendPriority?: number
  }
  runway?: {
    status?: string
    projectedExhaustedAt?: string
  }
}

export interface QuotaState {
  status?: string
  authStatus?: string
  stale?: boolean
  retryAfter?: string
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
  windows: QuotaWindow[]
  effective?: EffectiveQuota
  readAt: number
  failed?: true
  retryAfter?: string
}

export type ReadAccount = ({
  account,
  reuse,
}: {
  account: Account
  reuse?: boolean
}) => Promise<AccountReading>
