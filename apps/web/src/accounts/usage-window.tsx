import { useState } from 'react'
import type { Machine } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import type { RowActions } from '#web-machines/row-details.tsx'
import { MachinesTab } from '#web-machines/machines-tab.tsx'
import { filledRange, rangeReaching, type RangeId } from '#web-machines/ranges.ts'
import { isHot } from '#web-machines/readings.ts'
import { openedMachine, useMachines, useReadingMachines, type ShownMachine } from '#web-machines/use-machines.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { panelId, tabId, Tabs } from '#web-shared/ui/tabs.tsx'
import { AccountsActions, AccountsTab, useAccounts } from './accounts-tab.tsx'
import { closeUsage, useUsageOpen } from './usage-open.ts'

const PREFIX = 'usage'
const ACCOUNTS = 'accounts'
const MACHINES = 'machines'
const HERE: Machine['reach'] = 'here'
const ANY_MACHINES = '*'

function MachinesLabel({ hot }: { hot: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      Machines
      {hot && <span className="text-red" role="img" aria-label="A machine is slowing down because of heat"><Icon name="temperature" size={ICON_SIZE.toolbar} /></span>}
    </span>
  )
}

interface Choice {
  range: RangeId
  madeFor?: string
}

function shownRange({
  choice: {
    range,
    madeFor,
  },
  watchedNow,
  machines,
}: {
  choice: Choice
  watchedNow: string
  machines: ShownMachine[]
}): RangeId {
  const now = Date.now()
  const watchedMs = machines.flatMap(({ watchedSince }) => {
    if (watchedSince === undefined) {
      return []
    }

    return [watchedSince === null ? 0 : now - watchedSince]
  })
  const chosen = madeFor === ANY_MACHINES || madeFor === watchedNow

  return chosen || !watchedMs.length ? range : filledRange({
    range,
    watchedMs: Math.max(...watchedMs),
  })
}

export function UsageWindow({
  command,
  connected,
  openCard,
  commandFor,
}: {
  command: Command
  commandFor: RowActions['commandFor']
  connected: boolean
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id?: string
  }): void
}) {
  const {
    open,
    moment,
  } = useUsageOpen()
  const [
    tab,
    setTab,
  ] = useState(ACCOUNTS)
  const [
    choice,
    setChoice,
  ] = useState<Choice>({ range: 'hour' })
  const [
    opened,
    setOpened,
  ] = useState<string>()
  const [
    shownMoment,
    setShownMoment,
  ] = useState<number>()

  if (moment !== shownMoment) {
    setShownMoment(moment)

    if (moment !== undefined) {
      setTab(MACHINES)
      setOpened(HERE)
      setChoice({
        range: rangeReaching({
          at: moment,
          now: Date.now(),
        }),
        madeFor: ANY_MACHINES,
      })
    }
  }

  const machines = useMachines({ command })

  const accounts = useAccounts({
    command,
    connected,
    active: open,
  })

  const showsMachines = tab === MACHINES
  const openedOne = openedMachine({
    machines: machines.machines,
    opened,
  })
  const watched = machines.machines.filter(machine => machine.watchedSince !== undefined)
  const watchedNow = watched.map(machine => machine.address).join(' ')
  const range = shownRange({
    choice,
    watchedNow,
    machines: openedOne ? [openedOne] : watched,
  })

  useReadingMachines({
    machines,
    range,
    active: open,
  })

  if (!open) {
    return null
  }

  const rowActions: RowActions = {
    commandFor,
    open: ({ opens }) => {
      closeUsage()
      openCard({
        titanId: opens.titan,
        id: opens.task,
      })
    },
  }

  const back = (
    <IconButton
      size="small"
      icon="arrow_left"
      iconSize={ICON_SIZE.inline}
      label="All machines"
      onClick={() => setOpened(undefined)}
    />
  )

  return (
    <Dialog
      title="Usage"
      className="usage-window h-usage-window-height! max-h-none! w-usage-window! max-phone:m-0 max-phone:h-dvh! max-phone:w-screen! max-phone:max-w-none! max-phone:rounded-none [&>.dialog-head]:min-h-12"
      lead={showsMachines && opened !== undefined ? back : undefined}
      actions={showsMachines ? undefined : <AccountsActions accounts={accounts} />}
      divider={false}
      close={closeUsage}
    >
      <div className="border-b border-line px-4 pt-1.5 text-ui">
        <Tabs
          tabs={[
            {
              id: ACCOUNTS,
              label: 'Accounts',
            },
            {
              id: MACHINES,
              label: <MachinesLabel hot={machines.machines.some(isHot)} />,
            },
          ]}
          selected={tab}
          select={({ id }) => {
            setTab(id)
            setOpened(undefined)
          }}
          prefix={PREFIX}
          label="Usage"
          divider={false}
        />
      </div>
      <div
        className="usage-body flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-3 pb-4"
        role="tabpanel"
        id={panelId({
          prefix: PREFIX,
          id: tab,
        })}
        aria-labelledby={tabId({
          prefix: PREFIX,
          id: tab,
        })}
        data-ui-surface={showsMachines ? 'machines' : 'usage'}
      >
        {showsMachines ? (
          <MachinesTab
            command={command}
            machines={machines}
            range={range}
            setRange={({ range: next }) => setChoice({
              range: next,
              madeFor: watchedNow,
            })}
            opened={opened}
            startAt={opened === HERE ? moment : undefined}
            open={({ address }) => setOpened(address)}
            rowActions={rowActions}
            leave={() => setOpened(undefined)}
          />
        ) : <AccountsTab command={command} connected={connected} accounts={accounts} />}
      </div>
    </Dialog>
  )
}
