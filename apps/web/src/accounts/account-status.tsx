import type { PageAccount } from '#accounts/usage.service.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { bindingWindow, when } from './plan-windows.tsx'
import { PROVIDERS } from '#agents/providers.ts'

export type QuotaTone = 'out' | 'low' | 'normal'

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

const TONE_TEXT: Record<QuotaTone, string> = {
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

export const accountLimits = ({ account }: { account: PageAccount }) =>
  account.windows.filter(({ forModel }) => !forModel)

const nextReset = ({ account }: { account: PageAccount }) => {
  const resetsAt = bindingWindow({ windows: accountLimits({ account }) })?.resetsAt

  return resetsAt ? when({ at: resetsAt }) : undefined
}

export const checksAgain = ({ at }: { at: string }) => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(
    undefined,
    {
      hour: 'numeric',
      minute: '2-digit',
    },
  )
  const today = date.toDateString() === new Date().toDateString()

  return today
    ? `Checks again at ${time}`
    : `Checks again ${date.toLocaleDateString(
      undefined,
      { weekday: 'short' },
    )} at ${time}`
}

const STATE_TEXT: Record<Exclude<PageAccount['state'], 'usable'>, string> = {
  'unknown': 'Unknown',
  'signed-out': 'Sign in needed',
  'unreadable': "Can't read",
  'not read': 'No plan to read',
  'reading': 'Reading…',
}

export const PALE = 'opacity-60'

export const showsLastNumbers = ({ account }: { account: PageAccount }) => account.state === 'unreadable'
  && (account.left !== undefined || account.windows.length > 0)

const readyWithoutPlan = ({ account }: { account: PageAccount }) => account.state === 'usable'
  && 'withoutPlanWindows' in PROVIDERS[account.provider]

export function AccountStatus({ account }: { account: PageAccount }) {
  const warnAt = useQuotaWarning()
  const reset = nextReset({ account })

  if (readyWithoutPlan({ account })) {
    return <span className="account-status shrink-0 text-ui text-muted">Ready</span>
  }

  if (showsLastNumbers({ account }) && account.readAt) {
    const read = `read ${when({ at: account.readAt })}`
    const text = account.left === undefined ? read : `${account.left}% left · ${read}`

    return <span className={`account-status shrink-0 text-ui whitespace-nowrap ${PALE}`}>{text}</span>
  }

  if (account.state !== 'usable') {
    const text = STATE_TEXT[account.state]

    return <span className={`account-status shrink-0 text-ui ${account.state === 'signed-out' ? 'font-bold' : 'text-muted'}`}>{text}</span>
  }

  const tone = quotaTone({
    left: account.left,
    warnAt,
  })
  const left = account.left === undefined ? 'Signed in' : `${account.left}% left`
  const amount = tone === 'out' ? 'Out' : left
  const text = reset ? `${amount} · resets ${reset}` : amount

  return <span className={`account-status shrink-0 text-ui whitespace-nowrap ${TONE_TEXT[tone]}`} data-tone={tone}>{text}</span>
}
