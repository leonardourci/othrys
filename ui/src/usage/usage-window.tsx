import { useCallback, useEffect, useRef, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
import { Tooltip, TooltipPanel } from '#web-shared/ui/tooltip.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { PROVIDERS } from '#web-workers/account-model-picker.tsx'
import { DISPATCH_CHANGED, useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { closeUsage, useUsageOpen } from './usage-open.ts'
import { SpentLists, type Spent } from './spent.tsx'
import { HelperSpentBlock } from './helper-spent.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { Bar, PlanWindowList, when } from './plan-windows.tsx'
import { TouchPlanWindows } from './plan-windows-touch.tsx'
import { AccountName, AccountRemove, AddAccount, useAccountWrites } from './account-edit.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'

interface AccountView {
  name: string
  label: string
  provider: Harness
  folder: string
  state: 'usable' | 'signed-out' | 'unknown' | 'unreadable' | 'not read'
  left?: number
  windows: PlanWindow[]
  runsOutAt?: string
  nextReadAt?: string
}

const PERIOD_OPTIONS = [
  {
    value: 'today',
    label: 'Today',
  },
  {
    value: 'week',
    label: 'Week',
  },
  {
    value: 'month',
    label: 'Month',
  },
]

const WARNING_PERCENT = 70
const CRITICAL_PERCENT = 90

const iconOf = ({ provider }: { provider: Harness }) =>
  PROVIDERS.find(item => item.harness === provider)?.icon ?? 'agent'

const toneOf = ({ used }: { used: number }) => {
  if (used >= CRITICAL_PERCENT) {
    return 'usage-critical'
  }

  return used >= WARNING_PERCENT ? 'usage-warning' : ''
}

function PlanWindows({ windows }: { windows: PlanWindow[] }) {
  return (
    <TooltipPanel>
      <PlanWindowList windows={windows} className="w-full max-w-(--spacing-usage-content) p-3" />
    </TooltipPanel>
  )
}

function AccountRow({
  account,
  writes,
  notify,
}: {
  account: AccountView
  writes: ReturnType<typeof useAccountWrites>
  notify({ text }: { text: string }): void
}) {
  const editable = writes.ready && account.provider !== 'agent'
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
  const pi = account.provider === 'pi'
  const states: Record<AccountView['state'], string> = {
    'usable': pi ? 'Ready' : account.left === undefined ? 'Read' : `${account.left}% left`,
    'unknown': 'Unknown',
    'signed-out': pi ? 'Sign in needed' : 'Signed out',
    'unreadable': "Can't read",
    'not read': 'No plan to read',
  }
  const status = states[account.state]
  const reset = binding?.resetsAt ? `Resets ${when({ at: binding.resetsAt })}` : undefined
  const meta = runsOut ? `Runs out ${when({ at: runsOut })}` : reset
  const bar = binding && <Bar used={binding.used} label={`${binding.label} used`} tone={tone} />
  const touch = useTouch()

  return (
    <li className="usage-account group/account flex gap-2.5 border-t border-subtle py-2.5 first:border-t-0" data-account={account.name} data-state={account.state}>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-1.5">
          <Icon name={iconOf({ provider: account.provider })} size={ICON_SIZE.inline} />
          <AccountName
            label={account.label}
            editable={editable}
            save={({ label }) => writes.save({
              key: account.name,
              account: {
                provider: account.provider,
                label,
                folder: account.folder,
              },
            })}
          />
          <span className={`usage-status ml-auto text-ui ${account.state === 'usable' ? '' : 'text-muted'}`}>{status}</span>
        </span>
        {binding && (touch ? <TouchPlanWindows windows={account.windows} bar={bar} /> : (
          <Tooltip
            asChild
            interactive
            label="Plan windows"
            content={<PlanWindows windows={account.windows} />}
          >
            <span className="usage-account-bar" tabIndex={0}>{bar}</span>
          </Tooltip>
        ))}
        {meta && <span className={`usage-reset text-meta ${runsOut ? 'font-bold text-red' : 'text-muted'}`}>{meta}</span>}
        {account.nextReadAt && <span className="usage-next-read text-meta text-muted">Asks again {when({ at: account.nextReadAt })}</span>}
      </span>
      {editable && (
        <span className="usage-account-remove self-start opacity-0 group-hover/account:opacity-100 focus-within:opacity-100 has-[[data-open]]:opacity-100 [@media(hover:none)]:opacity-100">
          <AccountRemove
            label={account.label}
            remove={() => writes.remove({ key: account.name })}
            notify={notify}
          />
        </span>
      )}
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
      dispatch.default ?? [],
    ] as const,
    ...Object.entries(dispatch.rules ?? {}).map(([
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

function AccountsSection({
  command,
  accounts,
  error,
  notify,
}: {
  command: Command
  accounts?: AccountView[]
  error?: string
  notify({ text }: { text: string }): void
}) {
  const writes = useAccountWrites({ command })
  const [
    adding,
    setAdding,
  ] = useState(false)
  const empty = accounts?.length === 0

  return (
    <section className="usage-accounts flex flex-col" aria-label="Accounts">
      <span className="flex items-center justify-between">
        <h3 className="eyebrow">Accounts</h3>
        {!adding && (
          <IconButton
            className="usage-add-account"
            size="small"
            icon="plus"
            iconSize={ICON_SIZE.inline}
            label="Add account"
            disabled={!writes.ready}
            onClick={() => setAdding(true)}
          />
        )}
      </span>
      {error && <p className="usage-error text-ui text-red" role="alert">{error}</p>}
      {!accounts && !error && <p className="usage-loading text-ui text-muted">Reading accounts…</p>}
      {empty && !adding && <p className="usage-empty text-ui text-muted">No accounts yet. Add one with +.</p>}
      {accounts && !empty && (
        <ul className="flex flex-col">
          {accounts.map(account => (
            <AccountRow
              key={account.name}
              account={account}
              writes={writes}
              notify={notify}
            />
          ))}
        </ul>
      )}
      {adding && (
        <AddAccount
          save={({ account }) => writes.save({
            key: `${account.provider}:${crypto.randomUUID()}`,
            account,
          })}
          close={() => setAdding(false)}
        />
      )}
    </section>
  )
}

export function UsageWindow({ command }: { command: Command }) {
  const open = useUsageOpen()
  const latestLoad = useRef(0)
  const [
    accounts,
    setAccounts,
  ] = useState<AccountView[]>()
  const [
    error,
    setError,
  ] = useState<string>()
  const [
    period,
    setPeriod,
  ] = useState('week')
  const [
    spent,
    setSpent,
  ] = useState<Spent>()

  const load = useCallback(
    async ({ refresh = false }: { refresh?: boolean } = {}) => {
      const loadId = ++latestLoad.current

      try {
        const receipt = await command({
          name: 'usage',
          args: [
            '--period',
            period,
            ...refresh ? ['--refresh'] : [],
          ],
        })

        if (loadId === latestLoad.current) {
          setAccounts(receipt.accounts as AccountView[])
          setSpent(receipt.spent as Spent)
          setError(undefined)
        }
      } catch (failure) {
        if (loadId === latestLoad.current) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }
    },
    [
      command,
      period,
    ],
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

  useEffect(
    () => {
      if (!open) {
        return
      }

      const reload = () => void load()
      window.addEventListener(
        DISPATCH_CHANGED,
        reload,
      )

      return () => window.removeEventListener(
        DISPATCH_CHANGED,
        reload,
      )
    },
    [
      open,
      load,
    ],
  )

  if (!open) {
    return null
  }

  return (
    <Dialog
      title="Usage"
      className="usage-window max-phone:m-0 max-phone:h-dvh max-phone:max-h-none max-phone:w-screen max-phone:max-w-none max-phone:rounded-none"
      close={closeUsage}
      actions={(
        <>
          <Segmented
            label="Period"
            value={period}
            options={PERIOD_OPTIONS}
            onChange={({ value }) => {
              if (value === period) {
                return
              }

              latestLoad.current++
              setSpent(undefined)
              setPeriod(value)
            }}
          />
          <RefreshButton
            size="small"
            iconSize={ICON_SIZE.inline}
            label="Read accounts again"
            refresh={() => load({ refresh: true })}
          />
        </>
      )}
    >
      <div className="usage-body flex min-h-0 flex-col gap-4 overflow-auto px-4 pt-2 pb-4">
        <AccountsSection
          command={command}
          accounts={accounts}
          error={error}
          notify={({ text }) => setError(text)}
        />
        <Rules command={command} />
        {spent && <HelperSpentBlock helper={spent.helper} />}
        {spent && (
          <section className="usage-spent flex flex-col" aria-label="Spent">
            <h3 className="eyebrow">Spent</h3>
            <SpentLists spent={spent} />
          </section>
        )}
      </div>
    </Dialog>
  )
}
