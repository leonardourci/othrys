import type { Harness } from '#workers/dispatch-config.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { bindingWindow, when } from '#web-usage/plan-windows.tsx'

// An account as `othrys usage` reads it.
export interface AccountView {
  name: string
  label: string
  provider: Harness
  folder: string
  signIn?: string
  state: 'usable' | 'signed-out' | 'unknown' | 'unreadable' | 'not read'
  left?: number
  windows: PlanWindow[]
}

export type QuotaTone = 'out' | 'low' | 'normal'

// Out when nothing is left, low at or under the owner's quota warning, normal above it.
export const quotaTone = ({
  left,
  warnAt,
}: {
  left?: number
  warnAt: number
}): QuotaTone => {
  if (left === 0) {
    return 'out'
  }

  return left !== undefined && left <= warnAt ? 'low' : 'normal'
}

export const TONE_TEXT: Record<QuotaTone, string> = {
  out: 'font-bold text-red',
  low: 'text-gold',
  normal: '',
}

export const TONE_BAR: Record<QuotaTone, string> = {
  out: 'usage-critical',
  low: 'usage-warning',
  normal: '',
}

export function useQuotaWarning() {
  return useSharedSettings()?.quotaWarningPercent ?? 0
}

// The account's next reset: the soonest reset of the window that is most used.
export const nextReset = ({ account }: { account: AccountView }) => {
  const resetsAt = bindingWindow({ windows: account.windows })?.resetsAt

  return resetsAt ? when({ at: resetsAt }) : undefined
}

const STATE_TEXT: Record<Exclude<AccountView['state'], 'usable'>, string> = {
  'unknown': 'Unknown',
  'signed-out': 'Sign in needed',
  'unreadable': "Can't read",
  'not read': 'No plan to read',
}

// Pi bills per use, so a Pi login that works has no plan to read and is simply ready.
const readyWithoutPlan = ({ account }: { account: AccountView }) => account.provider === 'pi' && (account.state === 'usable' || account.state === 'not read')

export function AccountStatus({ account }: { account: AccountView }) {
  const warnAt = useQuotaWarning()
  const reset = nextReset({ account })

  if (readyWithoutPlan({ account })) {
    return <span className="account-status shrink-0 text-ui text-muted">Ready</span>
  }

  if (account.state !== 'usable') {
    const text = STATE_TEXT[account.state]

    return <span className={`account-status shrink-0 text-ui ${account.state === 'signed-out' ? 'font-bold' : 'text-muted'}`}>{text}</span>
  }

  const tone = quotaTone({
    left: account.left,
    warnAt,
  })
  const left = account.left === undefined ? 'Read' : `${account.left}% left`
  const amount = tone === 'out' ? 'Out' : left
  const text = reset ? `${amount} · resets ${reset}` : amount

  return <span className={`account-status shrink-0 text-ui whitespace-nowrap ${TONE_TEXT[tone]}`} data-tone={tone}>{text}</span>
}
