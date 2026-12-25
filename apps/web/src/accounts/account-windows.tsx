import type { PageAccount } from '#usage/usage.service.ts'
import type { QuotaWindow } from '#usage/reading.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { quotaTone, showsLastNumbers, TONE_BAR, useQuotaWarning } from './account-status.tsx'
import { Bar, timeOrDay } from './plan-windows.tsx'

const FULL_PERCENT = 100
const HOURS_PER_DAY = 24

const LIMIT_NAMES: Record<string, string> = {
  session: '5 hours',
  week: 'Week',
}

const accountLimits = ({ account }: { account: PageAccount }) =>
  account.windows.filter(({ forModel }) => !forModel)

export const showsWindows = ({ account }: { account: PageAccount }) => {
  const hasNumbers = account.state === 'usable' || showsLastNumbers({ account })

  return hasNumbers && accountLimits({ account }).length > 0
}

const percentLeft = ({ limit }: { limit: QuotaWindow }) => Math.max(
  0,
  Math.round(FULL_PERCENT - limit.used),
)

function rateText({
  perHour,
  hours,
}: QuotaWindow): string | undefined {
  if (!perHour || !hours) {
    return undefined
  }

  const daily = hours > HOURS_PER_DAY
  const rate = daily ? perHour * HOURS_PER_DAY : perHour
  const amount = rate < 1 ? 'under 1' : Math.round(rate)

  return `${amount}% ${daily ? 'a day' : 'an hour'}`
}

function LimitText({ limit }: { limit: QuotaWindow }) {
  const left = percentLeft({ limit })
  const out = left === 0
  const rate = out || limit.emptyAt ? undefined : rateText(limit)

  return (
    <span className="account-limit-text w-72 shrink-0 text-right whitespace-nowrap tabular-nums max-phone:w-full max-phone:pl-16 max-phone:text-left">
      {out ? <b className="text-red">Out</b> : `${left}% left`}
      {!out && limit.emptyAt && (
        <>
          {' · '}
          <b className="text-red">empty {timeOrDay({ at: limit.emptyAt })}</b>
        </>
      )}
      {rate && <span className="text-muted"> · {rate}</span>}
      {limit.resetsAt && <span className="text-muted"> · resets {timeOrDay({ at: limit.resetsAt })}</span>}
    </span>
  )
}

function Limit({ limit }: { limit: QuotaWindow }) {
  const warnAt = useQuotaWarning()
  const left = percentLeft({ limit })
  const name = LIMIT_NAMES[limit.label] ?? limit.label
  const tone = limit.emptyAt ? 'out' : quotaTone({
    left,
    warnAt,
  })
  const evenPace = limit.timeLeft === undefined ? undefined : FULL_PERCENT - limit.timeLeft
  const showsPace = left > 0 && evenPace !== undefined

  return (
    <span className="account-limit flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta" data-limit={limit.label}>
      <span className="w-13 shrink-0 text-left">{name}</span>
      <span className="relative min-w-0 flex-1">
        <Bar used={limit.used} label={`${name} used`} tone={TONE_BAR[tone]} />
        {showsPace && (
          <i
            className="account-even-pace absolute -inset-y-0.75 w-0.5 rounded bg-ink"
            aria-hidden
            style={runtimeStyle({ left: `${evenPace}%` })}
          />
        )}
      </span>
      <LimitText limit={limit} />
    </span>
  )
}

export function AccountWindows({ account }: { account: PageAccount }) {
  return (
    <span className="usage-account-limits flex w-full flex-col gap-1.5 font-normal normal-case">
      {accountLimits({ account }).map(limit => <Limit key={limit.label} limit={limit} />)}
    </span>
  )
}
