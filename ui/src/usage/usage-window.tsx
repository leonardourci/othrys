import { useCallback, useEffect, useRef, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { LEVELS } from '#workers/levels.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
import { Tooltip, TooltipPanel } from '#web-shared/ui/tooltip.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { DISPATCH_CHANGED } from '#web-workers/heads-dispatch.ts'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { AccountAddRow } from '#web-models/account-add-row.tsx'
import { AccountRow } from '#web-models/account-row.tsx'
import { AccountStatus, checksAgain, quotaTone, TONE_BAR, useQuotaWarning, type AccountView } from '#web-models/account-status.tsx'
import { useAccountWrites } from '#web-models/account-writes.ts'
import { LevelRow } from '#web-models/level-row.tsx'
import { useLevels } from '#web-models/use-levels.ts'
import { closeUsage, useUsageOpen } from './usage-open.ts'
import { SpentLists, type Spent } from './spent.tsx'
import { HelperSpentBlock } from './helper-spent.tsx'
import { Bar, bindingWindow, PlanWindowList } from './plan-windows.tsx'
import { TouchPlanWindows } from './plan-windows-touch.tsx'
import { SignInCommand } from './sign-in.tsx'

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
            className="add-account"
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
              name={account.name}
              fields={{
                provider: account.provider,
                label: account.label,
                folder: account.folder,
              }}
              writes={writes}
              status={<AccountStatus account={account} />}
              notify={notify}
            >
              <PlanBar account={account} />
              {account.nextReadAt && <span className="usage-next-read text-meta text-muted">{checksAgain({ at: account.nextReadAt })}</span>}
              {account.state === 'signed-out' && <SignInCommand command={account.signIn} />}
            </AccountRow>
          ))}
        </ul>
      )}
      {adding && (
        <AccountAddRow
          command={command}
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

function LevelsSection({
  command,
  notify,
}: {
  command: Command
  notify({ text }: { text: string }): void
}) {
  const levels = useLevels({
    command,
    notify,
  })

  if (!levels.document) {
    return null
  }

  return (
    <section className="usage-levels flex flex-col" aria-label="Dispatch levels">
      <h3 className="eyebrow">Dispatch levels</h3>
      {levels.nowError && <p className="text-meta text-red" role="status">{levels.nowError}</p>}
      <ul className="flex flex-col">
        {[...LEVELS].reverse().map(level => (
          <li key={level} className="border-t border-subtle py-2.5 first:border-t-0">
            <LevelRow
              level={level}
              levels={levels}
              command={command}
              connected
            />
          </li>
        ))}
      </ul>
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
        <LevelsSection
          command={command}
          notify={({ text }) => setError(text)}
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
