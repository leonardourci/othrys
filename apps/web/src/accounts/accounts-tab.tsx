import { useEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { PageAccount } from '#usage/usage.service.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
import { Tooltip, TooltipPanel } from '#web-shared/ui/tooltip.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { AccountsAndLevels } from './accounts-and-levels.tsx'
import { checksAgain, PALE, quotaTone, showsLastNumbers, TONE_BAR, useQuotaWarning } from './account-status.tsx'
import { useAccountReadings } from './use-account-readings.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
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

function PlanBar({ account }: { account: PageAccount }) {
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

function AccountPlan({ account }: { account: PageAccount }) {
  const bar = <PlanBar account={account} />

  return (
    <>
      {showsLastNumbers({ account }) ? <div className={PALE}>{bar}</div> : bar}
      {account.nextReadAt && <span className="usage-next-read text-meta text-muted">{checksAgain({ at: account.nextReadAt })}</span>}
    </>
  )
}

export function useAccounts({
  command,
  connected,
  active,
}: {
  command: Command
  connected: boolean
  active: boolean
}) {
  const readings = useAccountReadings()
  const labels = readings?.list.map(account => account.label).join('\n')
  const spentLabels = useRef(labels)
  const [
    error,
    setError,
  ] = useState<string>()
  const [
    period,
    setPeriod,
  ] = useState('week')
  const spent = useCachedList<Spent>({
    key: `usage-spent:${period}`,
    connected: connected && active,
    open: active,
    fetch: async () => (await command({
      name: 'usage',
      args: [
        '--kept',
        '--period',
        period,
      ],
    })).spent as Spent,
  })

  useEffect(
    () => {
      setError(undefined)
    },
    [readings],
  )

  useEffect(
    () => {
      if (active && spentLabels.current !== labels) {
        spent.reload()
      }

      spentLabels.current = labels
    },
    [
      active,
      labels,
    ],
  )

  const refresh = async () => {
    try {
      await command({
        name: 'usage',
        args: ['--refresh'],
      })
      setError(undefined)
      spent.reload()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return {
    error: error ?? spent.error,
    period,
    spent: spent.value,
    showError: ({ text }: { text: string }) => setError(text),
    refresh,
    choosePeriod: ({ value }: { value: string }) => setPeriod(value),
  }
}

type Accounts = ReturnType<typeof useAccounts>

export function AccountsActions({
  accounts: {
    period,
    choosePeriod,
    refresh,
  },
}: {
  accounts: Accounts
}) {
  return (
    <>
      <Segmented
        label="Period"
        value={period}
        options={PERIOD_OPTIONS}
        onChange={choosePeriod}
      />
      <RefreshButton
        size="small"
        iconSize={ICON_SIZE.inline}
        label="Read accounts again"
        refresh={refresh}
      />
    </>
  )
}

export function AccountsTab({
  command,
  connected,
  accounts: {
    error,
    spent,
    showError,
  },
}: {
  command: Command
  connected: boolean
  accounts: Accounts
}) {
  return (
    <>
      <AccountsAndLevels
        command={command}
        connected={connected}
        error={error}
        notify={showError}
        accountDetails={({ account }) => <AccountPlan account={account} />}
      />
      {spent && <HelperSpentBlock helper={spent.helper} />}
      {spent && (
        <section className="usage-spent flex flex-col" aria-label="Spent">
          <h3 className="eyebrow">Spent</h3>
          <SpentLists spent={spent} />
        </section>
      )}
    </>
  )
}
