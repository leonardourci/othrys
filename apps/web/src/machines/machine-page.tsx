import { useMemo, useState } from 'react'
import { CHART_POINTS, machineName, type MachineReading } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { HotLine } from './hot-line.tsx'
import { MachineCharts } from './machine-charts.tsx'
import { MachineName } from './machine-name.tsx'
import { measuresOf } from './measures.ts'
import { ProgramLine } from './program-line.tsx'
import { RangeChoice } from './range-choice.tsx'
import { dayText, isLong, MINUTE_MS, momentText, MONTH_MS, tookText, type RangeId } from './ranges.ts'
import { diskGb, isHot, reachText, systemText } from './readings.ts'
import type { RowActions } from './row-details.tsx'
import { recentView, useHistory, type HistoryView } from './use-history.ts'
import { chartIn, type ShownMachine } from './use-machines.ts'
import { useRan } from './use-ran.ts'

function Facts({
  view,
  range,
  reading,
  go,
}: {
  view: HistoryView
  range: RangeId
  reading: MachineReading
  go({ at }: { at: number }): void
}) {
  const {
    hottest,
    hot,
  } = view
  const moment = hottest && momentText({
    at: hottest.at,
    range,
  })
  const firstHot = hot.first
  const times = hot.times === 1 ? 'once' : `${hot.times} times`
  const saysWhenHot = reading.heat.state !== null

  return (
    <>
      {hottest && (
        <ChipButton onClick={() => go({ at: hottest.at })}>
          {`Hottest: ${Math.round(hottest.celsius)} °C ${isLong({ id: range }) ? 'on' : 'at'} ${moment}`}
        </ChipButton>
      )}
      {firstHot !== undefined && (
        <ChipButton icon="temperature" className="text-red!" onClick={() => go({ at: firstHot })}>
          {`Slowed down ${times}, ${tookText({ ms: hot.minutes * MINUTE_MS })}`}
        </ChipButton>
      )}
      {saysWhenHot && hot.times === 0 && <span className="text-meta text-muted">Never slowed down in this time.</span>}
    </>
  )
}

function Pager({
  view,
  back,
  goBack,
}: {
  view: HistoryView
  back: number
  goBack({ ms }: { ms: number }): void
}) {
  const atStart = view.since !== undefined && view.since >= view.span.from

  return (
    <span className="ml-auto inline-flex items-center gap-1 tabular-nums">
      <IconButton
        size="small"
        icon="chevron_left"
        iconSize={ICON_SIZE.inline}
        label="30 days earlier"
        disabled={atStart}
        onClick={() => goBack({ ms: MONTH_MS })}
      />
      <span>{dayText({ at: view.span.from })} to {dayText({ at: view.span.to })}</span>
      <IconButton
        size="small"
        icon="chevron_right"
        iconSize={ICON_SIZE.inline}
        label="30 days later"
        disabled={back === 0}
        onClick={() => goBack({ ms: -MONTH_MS })}
      />
    </span>
  )
}

interface Place {
  range: RangeId
  back: number
  at?: number
}

const placeIn = ({
  place,
  range,
}: {
  place: Place
  range: RangeId
}): Place => place.range === range ? place : {
  range,
  back: 0,
}

function MachineTimeline({
  command,
  machine,
  reading,
  startAt,
  range,
  rowActions,
}: {
  command: Command
  machine: ShownMachine
  startAt?: number
  reading: MachineReading
  range: RangeId
  rowActions: RowActions
}) {
  const [
    place,
    setPlace,
  ] = useState<Place>(() => ({
    range,
    back: startAt !== undefined && range === 'all' ? Math.max(
      0,
      Date.now() - startAt - MONTH_MS / 2,
    ) : 0,
    at: startAt,
  }))
  const {
    back,
    at,
  } = placeIn({
    place,
    range,
  })
  const read = useHistory({
    command,
    address: machine.address,
    range,
    points: CHART_POINTS.page,
    back,
  })
  const listed = chartIn({
    machine,
    range,
  })
  const coarse = useMemo(
    () => listed && recentView({ history: listed }),
    [listed],
  )
  const waitsWithCoarse = coarse !== undefined && back === 0 && (read.pale || !read.view)
  const {
    view,
    pale,
    error,
  } = waitsWithCoarse ? {
    view: coarse,
    pale: false,
    error: undefined,
  } : read
  const {
    ran,
    pale: ranPale,
    loadMore,
    loadAll,
  } = useRan({
    command,
    address: machine.address,
    range,
    back,
  })
  const unit = reading.cores.unit
  const total = reading.cores.total
  const memoryBytes = reading.memory?.totalBytes
  const measures = useMemo(
    () => measuresOf({
      cores: {
        total,
        unit,
        inUse: 0,
      },
      memory: memoryBytes === undefined ? null : {
        totalBytes: memoryBytes,
        usedBytes: 0,
      },
    }),
    [
      memoryBytes,
      total,
      unit,
    ],
  )

  if (!view) {
    return <p className="py-4 text-muted" role={error ? 'alert' : 'status'}>{error ?? 'Reading its history…'}</p>
  }

  const farthest = view.since === undefined ? 0 : Math.max(
    0,
    view.span.from + back - view.since,
  )
  const goBack = ({ ms }: { ms: number }) => setPlace(last => ({
    range,
    back: Math.min(
      farthest,
      Math.max(
        0,
        placeIn({
          place: last,
          range,
        }).back + ms,
      ),
    ),
  }))
  const show = ({ at: moment }: { at: number }) => setPlace(last => ({
    ...placeIn({
      place: last,
      range,
    }),
    at: moment,
  }))

  return (
    <>
      <ChipList className={`machine-facts mt-3 mb-3.5 min-h-8 ${pale ? 'opacity-40' : ''}`}>
        <Facts
          view={view}
          range={range}
          reading={reading}
          go={show}
        />
        {range === 'all' && <Pager view={view} back={back} goBack={goBack} />}
      </ChipList>
      <MachineCharts
        view={view}
        range={range}
        reading={reading}
        measures={measures}
        pale={pale}
        at={at}
        setAt={show}
        drag={range === 'all' ? ({ ms }) => goBack({ ms: -ms }) : undefined}
        ran={ran}
        ranPale={ranPale}
        loadMore={loadMore}
        loadAll={loadAll}
        rowActions={rowActions}
      />
    </>
  )
}

export function MachinePage({
  command,
  machine,
  startAt,
  range,
  setRange,
  rowActions,
  renamed,
  removed,
}: {
  command: Command
  machine: ShownMachine
  startAt?: number
  range: RangeId
  setRange({ range }: { range: RangeId }): void
  rowActions: RowActions
  renamed(): Promise<void>
  removed(): Promise<void>
}) {
  const { reading } = machine
  const about = [
    reading?.system && systemText({ system: reading.system }),
    reachText(machine),
    typeof reading?.heat.celsius === 'number' && `${Math.round(reading.heat.celsius)} °C now`,
    reading?.disk && `${Math.round(diskGb({ bytes: reading.disk.usedBytes }))} of ${Math.round(diskGb({ bytes: reading.disk.totalBytes }))} GB disk`,
  ].filter(Boolean).join(' · ')

  return (
    <section className="text-ui" aria-label={machineName(machine)}>
      <div className="flex min-h-10.5 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <MachineName
            command={command}
            address={machine.address}
            name={machineName(machine)}
            renamed={renamed}
          />
          <div className="text-meta text-muted">{about}</div>
        </div>
        <RangeChoice range={range} setRange={setRange} />
      </div>
      {reading && isHot({ reading }) && <div className="mt-2"><HotLine reading={reading} /></div>}
      {reading ? (
        <MachineTimeline
          command={command}
          machine={machine}
          reading={reading}
          startAt={startAt}
          range={range}
          rowActions={rowActions}
        />
      ) : <p className="py-4 text-muted">{machine.state === 'asking' ? 'Asking this machine…' : 'This machine does not answer.'}</p>}
      {machine.program?.installed && reading && (
        <ProgramLine command={command} version={reading.version} removed={removed} />
      )}
    </section>
  )
}
