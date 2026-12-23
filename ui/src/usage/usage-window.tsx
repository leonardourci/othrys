import { useCallback, useEffect, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
import { Tooltip, TooltipPanel } from '#web-shared/ui/tooltip.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { PROVIDERS } from '#web-workers/account-model-picker.tsx'
import { useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { closeUsage, useUsageOpen } from './usage-open.ts'

// One account as `othrys usage` lists it.
interface AccountView {
  name: string
  label: string
  provider: Harness
  state: 'usable' | 'signed-out' | 'unknown' | 'unreadable' | 'not read'
  left?: number
  windows: PlanWindow[]
  runsOutAt?: string
  pick?: number
}

const WARNING_PERCENT = 70
const CRITICAL_PERCENT = 90

const iconOf = ({ provider }: { provider: Harness }) =>
  PROVIDERS.find(item => item.harness === provider)?.icon ?? 'agent'

const when = ({ at }: { at: string }) => new Date(at).toLocaleString(
  undefined,
  {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  },
)

const toneOf = ({ used }: { used: number }) => {
  if (used >= CRITICAL_PERCENT) {
    return 'usage-critical'
  }

  return used >= WARNING_PERCENT ? 'usage-warning' : ''
}

function Bar({
  used,
  label,
  tone,
}: {
  used: number
  label: string
  tone: string
}) {
  return (
    <span
      className={`usage-window-bar block h-1.25 overflow-hidden rounded bg-subtle [&>i]:block [&>i]:h-full [&>i]:rounded [&>i]:bg-usage-tone ${tone}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={used}
    >
      <i
        style={runtimeStyle({
          width: `${Math.min(
            100,
            Math.max(
              0,
              used,
            ),
          )}%`,
        })}
      />
    </span>
  )
}

function PlanWindows({ windows }: { windows: PlanWindow[] }) {
  return (
    <TooltipPanel>
      <span className="usage-windows flex w-(--spacing-usage-tooltip) flex-col gap-1.5 p-3 text-meta">
        {windows.map(window => (
          <span key={window.label} className="flex flex-col gap-0.75">
            <span className="flex justify-between gap-2"><span>{window.label}</span><span>{window.used}% used</span></span>
            {window.resetsAt && <span className="opacity-76">Resets {when({ at: window.resetsAt })}</span>}
          </span>
        ))}
      </span>
    </TooltipPanel>
  )
}

function AccountRow({ account }: { account: AccountView }) {
  // The window closest to its limit decides the bar and the reset shown.
  const binding = account.windows.reduce<PlanWindow | undefined>(
    (
      worst,
      window,
    ) => !worst || window.used > worst.used ? window : worst,
    undefined,
  )
  const resetsFirst = binding?.resetsAt && account.runsOutAt
    && Date.parse(binding.resetsAt) <= Date.parse(account.runsOutAt)
  const runsOut = resetsFirst ? undefined : account.runsOutAt
  const tone = runsOut ? 'usage-critical' : toneOf({ used: binding?.used ?? 0 })
  const states: Record<AccountView['state'], string> = {
    'usable': account.left === undefined ? 'Read' : `${account.left}% left`,
    'unknown': 'Unknown',
    'signed-out': 'Signed out',
    'unreadable': "Can't read",
    'not read': 'No plan to read',
  }
  const status = states[account.state]
  const reset = binding?.resetsAt ? `Resets ${when({ at: binding.resetsAt })}` : undefined
  const meta = runsOut ? `Runs out ${when({ at: runsOut })}` : reset

  return (
    <li className="usage-account flex gap-2.5 border-t border-subtle py-2.5 first:border-t-0" data-account={account.name} data-state={account.state}>
      <span className="usage-pick flex size-5 flex-none items-center justify-center rounded-full border border-line text-meta text-muted tabular-nums" aria-label={account.pick ? `Dispatch picks it ${account.pick}` : 'Not picked'}>{account.pick ?? '–'}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-1.5">
          <Icon name={iconOf({ provider: account.provider })} size={ICON_SIZE.inline} />
          <b className="min-w-0 truncate font-mono">{account.label}</b>
          <span className={`usage-status ml-auto text-ui ${account.state === 'usable' ? '' : 'text-muted'}`}>{status}</span>
        </span>
        {binding && (
          <Tooltip
            asChild
            interactive
            label="Plan windows"
            content={<PlanWindows windows={account.windows} />}
          >
            <span className="usage-account-bar" tabIndex={0}>
              <Bar used={binding.used} label={`${binding.label} used`} tone={tone} />
            </span>
          </Tooltip>
        )}
        {meta && <span className={`usage-reset text-meta ${runsOut ? 'font-bold text-red' : 'text-muted'}`}>{meta}</span>}
      </span>
    </li>
  )
}

function Rules({ command }: { command: Command }) {
  const { effective } = useTitanDispatch({ command })
  const dispatch = effective?.dispatch
  const accounts = effective?.accounts ?? {}

  if (!dispatch) {
    return null
  }

  const rules = [
    [
      'default',
      dispatch.default,
    ] as const,
    ...Object.entries(dispatch.rules).map(([
      name,
      rule,
    ]) => [
      name,
      rule.candidates,
    ] as const),
  ]

  return (
    <section className="usage-rules flex flex-col" aria-label="Dispatch rules">
      <h3 className="eyebrow">Dispatch rules</h3>
      <ul className="flex flex-col">
        {rules.map(([
          name,
          candidates,
        ]) => (
          <li key={name} className="usage-rule grid grid-cols-content-action items-start gap-2 border-t border-subtle py-2 first:border-t-0 max-phone:grid-cols-1">
            <b className="font-mono">{name}</b>
            <span className="flex flex-wrap gap-1.5">
              {candidates.map((
                candidate,
                index,
              ) => {
                const account = candidate.account ? accounts[candidate.account] : undefined
                const accountName = account?.label ?? candidate.account ?? candidate.harness

                return (
                  <span key={index} className="usage-candidate inline-flex items-center gap-1 rounded-md bg-raised px-2 py-0.5 text-meta">
                    <Icon name={iconOf({ provider: candidate.harness })} size={ICON_SIZE.badge} />
                    <span className="font-mono">{accountName}</span>
                    {candidate.model && <span className="text-muted">{candidate.model}</span>}
                  </span>
                )
              })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function UsageWindow({ command }: { command: Command }) {
  const open = useUsageOpen()
  const [
    accounts,
    setAccounts,
  ] = useState<AccountView[]>()
  const [
    error,
    setError,
  ] = useState<string>()

  const load = useCallback(
    async ({ refresh = false }: { refresh?: boolean } = {}) => {
      try {
        const receipt = await command({
          name: 'usage',
          args: [
            ...refresh ? ['--refresh'] : [],
            '--json',
          ],
        })
        setAccounts(receipt.accounts as AccountView[])
        setError(undefined)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    },
    [command],
  )

  useEffect(
    () => {
      if (open) {
        void load()
      }
    },
    [
      open,
      load,
    ],
  )

  if (!open) {
    return null
  }

  const empty = accounts?.length === 0

  return (
    <Dialog
      title="Usage"
      className="usage-window max-phone:m-0 max-phone:h-dvh max-phone:max-h-none max-phone:w-screen max-phone:rounded-none"
      close={closeUsage}
      actions={(
        <RefreshButton
          size="small"
          iconSize={ICON_SIZE.inline}
          label="Read accounts again"
          refresh={() => load({ refresh: true })}
        />
      )}
    >
      <div className="usage-body flex min-h-0 flex-col gap-4 overflow-auto px-4 pt-2 pb-4">
        <section className="usage-accounts flex flex-col" aria-label="Accounts">
          <h3 className="eyebrow">Accounts</h3>
          {error && <p className="usage-error text-ui text-red" role="alert">{error}</p>}
          {!accounts && !error && <p className="usage-loading text-ui text-muted">Reading accounts…</p>}
          {empty && <p className="usage-empty text-ui text-muted">No accounts yet. Add one in Settings.</p>}
          {accounts && !empty && (
            <ul className="flex flex-col">
              {accounts.map(account => <AccountRow key={account.name} account={account} />)}
            </ul>
          )}
        </section>
        <Rules command={command} />
      </div>
    </Dialog>
  )
}
