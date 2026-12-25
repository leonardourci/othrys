import { memo } from 'react'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import type { HistoryView, ShownPoint } from './use-history.ts'
import { momentText, type RangeId, type Span, type TimeMark } from './ranges.ts'

export const WIDTH = 1000
const HEIGHT = 72
const ROOM_ABOVE = 9
const UNWATCHED_PAUSE_IN_POINTS = 1.5
const HOT_LEAST_WIDTH = 2
const ROOM_FOR_TEXT = 20

interface Scale {
  min: number
  max: number
  ticks: number[]
  unit?: string
}

export interface Measure {
  label: string
  color: string
  scale: Scale
  valueOf({ point }: { point: ShownPoint }): number | null
  marksHeat?: true
}

interface Segment {
  from: number
  to: number
  corners: string[]
}

const topOf = ({
  value,
  scale,
}: {
  value: number
  scale: Scale
}) => {
  const share = (Math.min(
    Math.max(
      value,
      scale.min,
    ),
    scale.max,
  ) - scale.min) / (scale.max - scale.min)

  return HEIGHT - 1 - share * (HEIGHT - ROOM_ABOVE)
}

export const placeIn = ({
  at,
  span,
}: {
  at: number
  span: Span
}) => (at - span.from) / (span.to - span.from) * WIDTH

function segmentsOf({
  view,
  measure,
}: {
  view: HistoryView
  measure: Measure
}): Segment[] {
  const segments: Segment[] = []
  let last: ShownPoint | undefined

  for (const point of view.points) {
    const value = measure.valueOf({ point })

    if (value === null) {
      last = undefined

      continue
    }

    const from = placeIn({
      at: point.from,
      span: view.span,
    })
    const to = placeIn({
      at: point.to,
      span: view.span,
    })
    const top = topOf({
      value,
      scale: measure.scale,
    }).toFixed(1)
    const pause = last ? point.from - last.from : 0
    const follows = last && pause <= (last.to - last.from) * UNWATCHED_PAUSE_IN_POINTS
    const segment = segments.at(-1)
    last = point

    if (segment && follows) {
      segment.to = to
      segment.corners.push(`${from.toFixed(1)},${top}`)
    } else {
      segments.push({
        from,
        to,
        corners: [`${from.toFixed(1)},${top}`],
      })
    }
  }

  return segments
}

function hotSpans({ points }: { points: ShownPoint[] }): Span[] {
  const spans: Span[] = []

  for (const point of points) {
    if (!point.heat.hotMinutes) {
      continue
    }

    const last = spans.at(-1)

    if (last?.to === point.from) {
      last.to = point.to
    } else {
      spans.push({
        from: point.from,
        to: point.to,
      })
    }
  }

  return spans
}

function Lines({
  view,
  measure,
}: {
  view: HistoryView
  measure: Measure
}) {
  return segmentsOf({
    view,
    measure,
  }).map(({
    from,
    to,
    corners,
  }) => {
    const line = `${corners.join(' L')} H${to.toFixed(1)}`

    return (
      <g key={from}>
        <path className="opacity-10" d={`M${from.toFixed(1)},${HEIGHT} L${line} V${HEIGHT} Z`} fill="currentColor" />
        <path
          className="machine-line"
          d={`M${line}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    )
  })
}

export const Chart = memo(({
  view,
  measure,
  marks,
  range,
}: {
  view: HistoryView
  measure: Measure
  marks: TimeMark[]
  range: RangeId
}) => {
  const hot = measure.marksHeat ? hotSpans({ points: view.points }) : []
  const { since } = view
  const unwatched = since === undefined ? 0 : placeIn({
    at: Math.min(
      since,
      view.span.to,
    ),
    span: view.span,
  }) / WIDTH * 100

  return (
    <div className="relative">
      <svg
        className={`machine-chart block h-machine-chart w-full overflow-hidden ${measure.color}`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={measure.label}
      >
        {marks.map(mark => (
          <line
            key={mark.at}
            className="stroke-subtle"
            x1={mark.left * WIDTH / 100}
            x2={mark.left * WIDTH / 100}
            y1={0}
            y2={HEIGHT}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {measure.scale.ticks.map(tick => {
          const top = topOf({
            value: tick,
            scale: measure.scale,
          })

          return (
            <line
              key={tick}
              className="stroke-line"
              x1={0}
              x2={WIDTH}
              y1={top}
              y2={top}
              vectorEffect="non-scaling-stroke"
            />
          )
        })}
        {hot.map(span => {
          const from = placeIn({
            at: span.from,
            span: view.span,
          })
          const to = placeIn({
            at: span.to,
            span: view.span,
          })

          return (
            <rect
              key={span.from}
              className="machine-hot fill-red opacity-20"
              x={from}
              y={0}
              width={Math.max(
                HOT_LEAST_WIDTH,
                to - from,
              )}
              height={HEIGHT}
            />
          )
        })}
        <Lines view={view} measure={measure} />
      </svg>
      {since !== undefined && unwatched > ROOM_FOR_TEXT && (
        <span
          className="absolute inset-y-0 left-0 grid items-center justify-items-end overflow-hidden pr-1 text-meta text-muted"
          style={runtimeStyle({ width: `${unwatched}%` })}
        >
          <span className="bg-surface px-1 whitespace-nowrap">
            No readings before {momentText({
              at: since,
              range,
            })}
          </span>
        </span>
      )}
      {view.loading.map(span => {
        const left = Math.max(
          0,
          placeIn({
            at: span.from,
            span: view.span,
          }) / WIDTH * 100,
        )
        const right = Math.min(
          100,
          placeIn({
            at: span.to,
            span: view.span,
          }) / WIDTH * 100,
        )

        return (
          <span
            key={span.from}
            className="absolute inset-y-0 grid place-items-center overflow-hidden bg-raised text-meta text-muted"
            style={runtimeStyle({
              left: `${left}%`,
              width: `${right - left}%`,
            })}
          >Loading
          </span>
        )
      })}
    </div>
  )
})
Chart.displayName = 'Chart'

export function ChartScale({ scale }: { scale: Scale }) {
  return (
    <div className="relative" aria-hidden="true">
      {scale.ticks.map(tick => (
        <span
          key={tick}
          className="absolute right-2 -translate-y-1/2 text-meta text-muted tabular-nums"
          style={runtimeStyle({
            top: topOf({
              value: tick,
              scale,
            }),
          })}
        >{tick}{scale.unit}
        </span>
      ))}
    </div>
  )
}

export function Spark({
  view,
  measure,
}: {
  view?: HistoryView
  measure: Measure
}) {
  return (
    <svg
      className={`mt-0.5 block h-machine-spark w-full ${measure.color}`}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect
        className="machine-ground opacity-5"
        width={WIDTH}
        height={HEIGHT}
        fill="currentColor"
      />
      <line
        className="opacity-30"
        x2={WIDTH}
        y1={HEIGHT}
        y2={HEIGHT}
        stroke="currentColor"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
      {view && <Lines view={view} measure={measure} />}
    </svg>
  )
}
