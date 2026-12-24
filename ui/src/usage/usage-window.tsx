import { useCallback, useEffect, useRef, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
import { Tooltip, TooltipPanel } from '#web-shared/ui/tooltip.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { DISPATCH_CHANGED } from '#web-workers/heads-dispatch.ts'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { AccountsAndLevels } from '#web-models/accounts-and-levels.tsx'
import { checksAgain, quotaTone, TONE_BAR, useQuotaWarning, type AccountView } from '#web-models/account-status.tsx'
import { closeUsage, useUsageOpen } from './usage-open.ts'
import { SpentLists, type Spent } from './spent.tsx'
import { HelperSpentBlock } from './helper-spent.tsx'
import { Bar, bindingWindow, PlanWindowList } from './plan-windows.tsx'
import { TouchPlanWindows } from './plan-windows-touch.tsx'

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

function PlanWindows({ windows }: { windows: PlanWindow[] }) {
  return (
    <TooltipPanel>
      <PlanWindowList windows={windows} className="w-full max-w-(--spacing-usage-content) p-3" />
    </TooltipPanel>
  )
}

function PlanBar({ account }: { account: AccountView }) {
  const warnAt = useQuotaWarning()
  const touch = useTouch()
  const binding = bindingWindow({ windows: account.windows })

  if (!binding) {
    return null
  }

  const tone = quotaTone({
    left: account.left,
    warnAt,
  })
  const bar = <Bar used={binding.used} label={`${binding.label} used`} tone={TONE_BAR[tone]} />

  return touch ? <TouchPlanWindows windows={account.windows} bar={bar} /> : (
    <Tooltip
      asChild
      interactive
      label="Plan windows"
      content={<PlanWindows windows={account.windows} />}
    >
      <span className="usage-account-bar" tabIndex={0}>{bar}</span>
    </Tooltip>
  )
}

function AccountPlan({ account }: { account: AccountView }) {
  return (
    <>
      <PlanBar account={account} />
      {account.nextReadAt && <span className="usage-next-read text-meta text-muted">{checksAgain({ at: account.nextReadAt })}</span>}
    </>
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
        <AccountsAndLevels
          command={command}
          connected
          accounts={accounts}
          error={error}
          notify={({ text }) => setError(text)}
          accountDetails={({ account }) => <AccountPlan account={account} />}
        />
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
