import { useEffect, useMemo, type ReactNode } from 'react'
import { machineName, type MachineReading } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Bar } from '#web-accounts/plan-windows.tsx'
import { Spark, type Measure } from './chart.tsx'
import { measuresOf } from './measures.ts'
import type { RangeId } from './ranges.ts'
import { diskGb, memoryGb, reachText, systemText } from './readings.ts'
import { minuteNow } from './newest-minute.ts'
import { recentView, type HistoryView } from './use-history.ts'
import { chartIn, type ShownMachine } from './use-machines.ts'
import { useLastShown } from './use-pages.ts'
import { readRanAhead } from './use-ran.ts'
import { Warnings } from './warnings.tsx'

function Stat({
  value,
  unit,
  children,
}: {
  value: string | number
  unit: string
  children?: ReactNode
}) {
  return (
    <span className="block min-w-0 font-normal">
      <span className="block truncate text-ui tabular-nums"><b className="text-chat">{value}</b> {unit}</span>
      {children}
    </span>
  )
}

function DiskStat({ disk }: { disk: NonNullable<MachineReading['disk']> }) {
  const used = Math.round(diskGb({ bytes: disk.usedBytes }))
  const total = Math.round(diskGb({ bytes: disk.totalBytes }))

  return (
    <Stat value={used} unit={`of ${total} GB disk`}>
      <span className="mt-0.5 flex h-machine-spark flex-col justify-center"><Bar used={Math.round(disk.usedBytes / disk.totalBytes * 100)} label="Disk used" tone={disk.nearlyFullSince ? 'usage-warning' : ''} /></span>
    </Stat>
  )
}

function Stats({
  reading,
  view,
  pale,
}: {
  reading: MachineReading
  view?: HistoryView
  pale: boolean
}) {
  const {
    cores,
    heat,
    memory,
    disk,
  } = reading
  const measures = measuresOf(reading)
  const spark = ({ measure }: { measure: Measure }) => (
    <span className={`block ${pale ? 'opacity-40' : ''}`}><Spark view={view} measure={measure} /></span>
  )

  return (
    <>
      <Stat value={heat.celsius === null ? '–' : Math.round(heat.celsius)} unit="°C">{spark({ measure: measures.heat })}</Stat>
      <Stat value={Math.round(cores.inUse)} unit={`of ${cores.total} ${cores.unit}`}>{spark({ measure: measures.cores })}</Stat>
      {memory && measures.memory ? (
        <Stat value={Math.round(memoryGb({ bytes: memory.usedBytes }))} unit={`of ${measures.memory.scale.max} GB memory`}>
          {spark({ measure: measures.memory })}
        </Stat>
      ) : <span />}
      {disk ? <DiskStat disk={disk} /> : <span />}
    </>
  )
}

function MachineRow({
  command,
  machine,
  range,
  open,
}: {
  command: Command
  machine: ShownMachine
  range: RangeId
  open(): void
}) {
  const { reading } = machine
  const history = chartIn({
    machine,
    range,
  })
  const newest = useMemo(
    () => history && recentView({ history }),
    [history],
  )
  const {
    value: view,
    pale,
  } = useLastShown({
    value: newest,
    address: machine.address,
    range,
    what: 'list',
  })
  const answers = machine.state === 'answers'
  useEffect(
    () => {
      if (answers) {
        void readRanAhead({
          command,
          address: machine.address,
          newest: minuteNow(),
          ranges: [range],
        }).catch(() => undefined)
      }
    },
    [
      answers,
      command,
      machine.address,
      range,
    ],
  )
  const name = machineName(machine)
  const about = useMemo(
    () => [
      reading?.system && systemText({ system: reading.system }),
      reachText(machine),
      machine.state === 'away' && 'does not answer',
    ].filter(Boolean).join(' · '),
    [
      machine,
      reading,
    ],
  )

  return (
    <Button
      className={`machine-row -mx-2 grid! w-auto grid-cols-machine-row items-center gap-x-5 gap-y-1 rounded-md px-2 py-3 text-left max-phone:grid-cols-2 max-phone:gap-y-2.5 ${machine.state === 'away' ? 'opacity-60' : ''}`}
      aria-label={`Open ${name}`}
      onClick={open}
    >
      <span className="block min-w-0 max-phone:col-span-full">
        <b className="block truncate text-chat">{name}</b>
        <span className="block truncate text-meta font-normal text-muted">{about}</span>
      </span>
      {reading && <Stats reading={reading} view={view} pale={pale} />}
      <span className="col-start-6 text-muted max-phone:hidden"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
      {reading && <Warnings reading={reading} />}
    </Button>
  )
}

export function MachineList({
  command,
  machines,
  range,
  open,
}: {
  command: Command
  machines: ShownMachine[]
  range: RangeId
  open({ address }: { address: string }): void
}) {
  return (
    <ul className="machine-list">
      {machines.map(machine => (
        <li key={machine.address} className="flex flex-col border-t border-subtle first:border-t-0">
          <MachineRow
            command={command}
            machine={machine}
            range={range}
            open={() => open({ address: machine.address })}
          />
        </li>
      ))}
    </ul>
  )
}
