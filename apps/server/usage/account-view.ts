import { signInFor } from '#workers/login-command.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import type { PlanWindow } from '#workers/provider.ts'
import type { AccountReading } from './reading.ts'

export interface AccountUsage {
  name: string
  label: string
  provider: Harness
  folder: string
  reading?: AccountReading
}

export interface AccountView extends Omit<AccountUsage, 'reading'> {
  state: 'usable' | 'signed-out' | 'unknown' | 'unreadable' | 'not read'
  signIn?: string
  plan?: string
  left?: number
  windows: PlanWindow[]
  runsOutAt?: string
  readAt?: string
  nextReadAt?: string
}

function stateOf({ reading }: { reading?: AccountReading }): AccountView['state'] {
  if (!reading) {
    return 'not read'
  }

  if (reading.auth === 'signed-out') {
    return 'signed-out'
  }

  return reading.failed ? 'unreadable' : reading.auth
}

export function accountView({
  usage: {
    reading,
    ...account
  },
}: { usage: AccountUsage }): AccountView {
  const runway = reading?.effective?.runway
  const left = reading?.effective?.effectivePercentRemaining
  const waits = Date.parse(reading?.retryAfter ?? '') > Date.now()

  return {
    ...account,
    state: stateOf({ reading }),
    signIn: signInFor({ account }),
    ...(reading?.plan ? { plan: reading.plan } : {}),
    ...(left === undefined ? {} : { left }),
    windows: reading?.windows ?? [],
    ...(runway?.status === 'projected_exhaustion' && runway.projectedExhaustedAt ? { runsOutAt: runway.projectedExhaustedAt } : {}),
    ...(reading ? { readAt: new Date(reading.readAt).toISOString() } : {}),
    ...(waits ? { nextReadAt: reading?.retryAfter } : {}),
  }
}
