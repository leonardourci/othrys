import { useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { AddMachine } from './add-machine.tsx'
import { MachineList } from './machine-list.tsx'
import { MachinePage } from './machine-page.tsx'
import { RangeChoice } from './range-choice.tsx'
import type { RangeId } from './ranges.ts'
import type { Machines } from './use-machines.ts'

function NoReadings() {
  return (
    <div className="grid justify-items-center gap-1 px-2.5 py-6 text-center">
      <Icon name="laptop" size={ICON_SIZE.control} />
      <h4 className="font-bold">See how this machine is doing</h4>
      <p className="max-w-prose text-muted">Heat, cores in use and memory, read by othrys-vitals, a small program that only reads. It isn’t running on this machine yet.</p>
    </div>
  )
}

export function MachinesTab({
  command,
  machines: {
    machines,
    read,
  },
  range,
  setRange,
  opened,
  open,
}: {
  command: Command
  machines: Machines
  range: RangeId
  setRange({ range }: { range: RangeId }): void
  opened?: string
  open({ address }: { address: string }): void
}) {
  const [
    adding,
    setAdding,
  ] = useState(false)
  const machine = machines.find(({ address }) => address === opened)

  if (machine) {
    return (
      <MachinePage
        key={machine.address}
        command={command}
        machine={machine}
        range={range}
        setRange={setRange}
        renamed={() => read({ address: machine.address })}
      />
    )
  }

  const nothingHere = machines.every(({
    reach,
    state,
    reading,
  }) => reach === 'here' && state === 'away' && !reading)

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
        <RangeChoice range={range} setRange={setRange} />
      </div>
      {adding && <AddMachine command={command} />}
      {nothingHere ? <NoReadings /> : (
        <MachineList
          command={command}
          machines={machines}
          range={range}
          open={open}
        />
      )}
    </section>
  )
}
