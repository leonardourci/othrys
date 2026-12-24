import { useMemo, type ReactNode } from 'react'
import type { MachineReading } from '#machines/model.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { Chart, ChartScale, type Measure } from './chart.tsx'
import type { MachineMeasures } from './measures.ts'
import { momentText, timeMarks, type RangeId, type TimeMark } from './ranges.ts'
import { memoryGb } from './readings.ts'
import type { HistoryView, ShownPoint } from './use-history.ts'
import { usePointerTime } from './use-pointer-time.ts'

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

function TimeAxis({ marks }: { marks: TimeMark[] }) {
  const inside = marks.filter(mark => mark.left > 2 && mark.left < 97)

  return (
    <div className="-mt-2 mb-3.5 grid h-4 grid-cols-machine-chart max-phone:grid-cols-machine-chart-phone" aria-hidden="true">
      <div className="relative col-start-3 max-phone:col-start-2">
        {inside.map((
          mark,
          index,
        ) => (
          <span
            key={mark.at}
            className={`absolute -translate-x-1/2 text-meta whitespace-nowrap text-muted tabular-nums ${index % 2 ? 'max-phone:hidden' : ''}`}
            style={runtimeStyle({ left: `${mark.left}%` })}
          >{mark.text}
          </span>
        ))}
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
  children,
}: {
  view: HistoryView
  range: RangeId
  reading: MachineReading
  measures: MachineMeasures
  pale: boolean
  at?: number
  setAt({ at }: { at: number }): void
  drag?({ ms }: { ms: number }): void
  children?: ReactNode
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
  const pointer = usePointerTime({
    span: view.span,
    show: setAt,
    drag,
  })
  const inView = at !== undefined && at >= view.span.from && at < view.span.to
  const point = inView ? pointAt({
    view,
    at,
  }) : undefined
  const shown = inView ? shownAt({
    point,
    measures,
  }) : shownNow({
    reading,
    measures,
  })
  const place = inView ? (at - view.span.from) / (view.span.to - view.span.from) * 100 : 100

  return (
    <div
      ref={pointer.plots}
      className={`machine-charts relative ${pale ? 'opacity-40' : ''} ${drag ? 'cursor-grab active:cursor-grabbing' : ''}`}
      {...pointer.handlers}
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
      <TimeAxis marks={marks} />
      <div className="grid grid-cols-machine-chart max-phone:grid-cols-machine-chart-phone">
        <span className="machine-moment-time col-start-3 text-meta text-muted tabular-nums max-phone:col-start-2">
          {inView ? momentText({
            at,
            range,
          }) : 'Now'}
        </span>
      </div>
      {children}
      <div className="pointer-events-none absolute inset-0 grid grid-cols-machine-chart overflow-hidden max-phone:grid-cols-machine-chart-phone" aria-hidden="true">
        <div className="col-start-3 overflow-hidden max-phone:col-start-2">
          <div
            className="machine-moment h-full w-full border-l-2 border-ink opacity-55"
            style={runtimeStyle({ transform: `translateX(calc(${place}% - 2px))` })}
          />
        </div>
      </div>
    </div>
  )
}
