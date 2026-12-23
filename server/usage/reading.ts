import type { PlanWindow } from '#workers/provider.ts'
import type { Account } from '#workers/dispatch-config.ts'

export interface EffectiveQuota {
  status?: string
  effectivePercentRemaining?: number
  runway?: { status?: string }
  selection?: {
    status?: string
    spendPriority?: number
  }
}

// What one read of an account's plan says, whichever program read it.
export interface AccountReading {
  auth: 'usable' | 'signed-out' | 'unknown'
  plan?: string
  windows: PlanWindow[]
  // The account's availability across all models; absent when the reading is stale or unknown.
  effective?: EffectiveQuota
  // When quota-axi was asked, in milliseconds since the epoch.
  readAt: number
  // Set when the read gave no answer at all (the program failed, timed out or printed nothing usable).
  failed?: true
}

export type ReadAccount = ({ account }: { account: Account }) => Promise<AccountReading>
