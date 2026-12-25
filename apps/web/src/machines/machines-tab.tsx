import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { AddMachine } from './add-machine.tsx'
import { InstallOffer } from './install-offer.tsx'
import { MachineList } from './machine-list.tsx'
import { MachinePage } from './machine-page.tsx'
import { RanHere } from './ran-here.tsx'
import type { RowActions } from './row-details.tsx'
import { RangeChoice } from './range-choice.tsx'
import type { RangeId } from './ranges.ts'
import { openedMachine, type Machines } from './use-machines.ts'

export function MachinesTab({
  command,
  machines: {
    machines,
    read,
    noteWatched,
  },
  range,
  setRange,
  opened,
  startAt,
  open,
  rowActions,
  leave,
}: {
  command: Command
  machines: Machines
  range: RangeId
  setRange({ range }: { range: RangeId }): void
  opened?: string
  startAt?: number
  open({ address }: { address: string }): void
  rowActions: RowActions
  leave(): void
}) {
  const [
    adding,
    setAdding,
  ] = useState(false)
  const machine = openedMachine({
    machines,
    opened,
  })

  if (machine) {
    return (
      <MachinePage
        key={machine.address}
        command={command}
        machine={machine}
        startAt={startAt}
        range={range}
        setRange={setRange}
        noteWatched={noteWatched}
        rowActions={rowActions}
        renamed={() => read({ address: machine.address })}
        removed={async () => {
          await read({ address: machine.address })
          leave()
        }}
      />
    )
  }

  const missing = machines.find(({
    reach,
    state,
    reading,
  }) => reach === 'here' && state === 'away' && !reading)
  const shown = machines.filter(known => known !== missing)

  return (
    <section className="text-ui" aria-label="Machines">
      <div className="flex min-h-10.5 flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <h3 className="eyebrow">Machines</h3>
          <IconButton
            size="small"
            icon="plus"
            iconSize={ICON_SIZE.inline}
            label="Add a machine"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          />
        </span>
        {machines.length > 0 && <RangeChoice range={range} setRange={setRange} />}
      </div>
      {adding && <AddMachine command={command} />}
      {missing && (
        <InstallOffer
          command={command}
          program={missing.program}
          changed={() => read({ address: missing.address })}
        />
      )}
      <MachineList
        command={command}
        machines={shown}
        range={range}
        noteWatched={noteWatched}
        open={open}
      />
      {missing && (
        <RanHere
          command={command}
          address={missing.address}
          range={range}
          rowActions={rowActions}
        />
      )}
    </section>
  )
}
