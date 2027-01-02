import { useMemo } from 'react'
import type { MachineReading } from '#machines/model.ts'
import { Chart, ChartScale, type Measure } from './chart.tsx'
import type { MachineMeasures } from './measures.ts'
import { momentIn, timeMarks, type RangeId, type TimeMark } from './ranges.ts'
import type { RowActions } from './row-details.tsx'
import { memoryGb } from './readings.ts'
import { Timeline } from './timeline.tsx'
import type { HistoryView, ShownPoint } from './use-history.ts'
import type { RanView } from './use-ran.ts'

const pointAt = ({
  view,
  at,
}: {
  view: HistoryView
  at: number
}) => view.points.findLast(point => point.from <= at && at < point.to)

interface Shown {
  heat: string
  hot: boolean
  cores: string
  memory: string
}

const UNKNOWN = '–'

const whole = ({
  value,
  after,
}: {
  value: number | null | undefined
  after: string
}) => value === null || value === undefined ? UNKNOWN : `${Math.round(value)}${after}`

function shownAt({
  point,
  measures,
}: {
  point?: ShownPoint
  measures: MachineMeasures
}): Shown {
  const valueOf = ({ measure }: { measure?: Measure }) => point && measure?.valueOf({ point })

  return {
    heat: whole({
      value: valueOf({ measure: measures.heat }),
      after: ' °C',
    }),
    hot: !!point?.heat.hotMinutes,
    cores: whole({
      value: valueOf({ measure: measures.cores }),
      after: ` of ${measures.cores.scale.max}`,
    }),
    memory: whole({
      value: valueOf({ measure: measures.memory }),
      after: ` of ${measures.memory?.scale.max} GB`,
    }),
  }
}

function shownNow({
  reading,
  measures,
}: {
  reading: MachineReading
  measures: MachineMeasures
}): Shown {
  return {
    heat: whole({
      value: reading.heat.celsius,
      after: ' °C',
    }),
    hot: reading.heat.state === 'hot',
    cores: whole({
      value: reading.cores.inUse,
      after: ` of ${measures.cores.scale.max}`,
    }),
    memory: whole({
      value: reading.memory && memoryGb({ bytes: reading.memory.usedBytes }),
      after: ` of ${measures.memory?.scale.max} GB`,
    }),
  }
}

function ChartRow({
  view,
  measure,
  marks,
  range,
  value,
  tone = '',
}: {
  view: HistoryView
  measure: Measure
  marks: TimeMark[]
  range: RangeId
  value: string
  tone?: string
}) {
  return (
    <div className="machine-chart-row mb-4 grid grid-cols-machine-chart max-phone:grid-cols-machine-chart-phone">
      <div className="min-w-0 max-phone:col-span-full max-phone:flex max-phone:items-baseline max-phone:justify-between max-phone:pr-2">
        <div>{measure.label}</div>
        <b className={`machine-value text-pane tabular-nums ${tone}`}>{value}</b>
      </div>
      <ChartScale scale={measure.scale} />
      <div className="touch-pan-y" data-plot>
        <Chart
          view={view}
          measure={measure}
          marks={marks}
          range={range}
        />
      </div>
    </div>
  )
}

export function MachineCharts({
  view,
  range,
  reading,
  measures,
  pale,
  at,
  setAt,
  drag,
  ran,
  ranPale,
  loadMore,
  loadAll,
  rowActions,
}: {
  view: HistoryView
  range: RangeId
  reading: MachineReading
  measures: MachineMeasures
  pale: boolean
  at?: number
  setAt({ at }: { at: number }): void
  drag?({ ms }: { ms: number }): void
  ran?: RanView
  ranPale: boolean
  loadMore(): void
  loadAll({ wanted }: { wanted: boolean }): void
  rowActions: RowActions
}) {
  const marks = useMemo(
    () => timeMarks({
      span: view.span,
      range,
    }),
    [
      range,
      view.span,
    ],
  )
  const moment = momentIn({
    at,
    span: view.span,
  })
  const shown = moment === undefined ? shownNow({
    reading,
    measures,
  }) : shownAt({
    point: pointAt({
      view,
      at: view.span.to - 1,
    }),
    measures,
  })

  return (
    <Timeline
      span={view.span}
      steps={view.points}
      marks={marks}
      range={range}
      pale={pale}
      at={at}
      setAt={setAt}
      drag={drag}
      ran={ran}
      ranPale={ranPale}
      loadMore={loadMore}
      loadAll={loadAll}
      rowActions={rowActions}
    >
      <ChartRow
        view={view}
        measure={measures.heat}
        marks={marks}
        range={range}
        value={shown.heat}
        tone={shown.hot ? 'text-red' : ''}
      />
      <ChartRow
        view={view}
        measure={measures.cores}
        marks={marks}
        range={range}
        value={shown.cores}
      />
      {measures.memory && (
        <ChartRow
          view={view}
          measure={measures.memory}
          marks={marks}
          range={range}
          value={shown.memory}
        />
      )}
    </Timeline>
  )
}
