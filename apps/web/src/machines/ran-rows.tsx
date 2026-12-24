import { memo } from 'react'
import type { RanRow } from '#machines/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { placeIn, WIDTH } from './chart.tsx'
import type { Span } from './ranges.ts'
import type { RanView, ShownRow } from './use-ran.ts'

const HEIGHT = 16
const BAR_TOP = 2
const BAR_LEAST_WIDTH = 3

export type OpenRow = ({ opens }: { opens: NonNullable<RanRow['opens']> }) => void

export const runningAt = ({
  rows,
  at,
}: {
  rows: ShownRow[]
  at: number
}) => rows.filter(row => row.spans.some(span => span.from <= at && at < span.to))

export function runningText({ running }: { running: ShownRow[] }): string {
  const count = running.length

  if (running.some(row => !row.opens?.task)) {
    return `${count} running`
  }

  return count === 1 ? '1 task running' : `${count} tasks running`
}

function barsPath({
  spans,
  span,
}: {
  spans: Span[]
  span: Span
}): string {
  return spans.map(({
    from,
    to,
  }) => {
    const left = placeIn({
      at: from,
      span,
    })
    const right = placeIn({
      at: to,
      span,
    })
    const width = Math.max(
      BAR_LEAST_WIDTH,
      right - left,
    )
    const start = Math.min(
      left,
      WIDTH - width,
    )

    return `M${start.toFixed(1)},${BAR_TOP}h${width.toFixed(1)}V${HEIGHT - BAR_TOP}h-${width.toFixed(1)}Z`
  }).join('')
}

const RanLine = memo(({
  row: {
    title,
    opens,
    spans,
  },
  span,
  runs,
  open,
}: {
  row: ShownRow
  span: Span
  runs: boolean
  open: OpenRow
}) => {
  const place = 'ran-row grid! min-h-7.5 grid-cols-machine-chart items-center py-1.25 max-phone:grid-cols-machine-chart-phone'
  const line = (
    <>
      <span className={`block truncate text-left text-meta max-phone:col-span-full ${runs ? 'font-bold text-ink' : 'font-normal text-muted'}`}>{title}</span>
      <span className="col-start-3 block touch-pan-y max-phone:col-start-2" data-plot>
        <svg
          className={`ran-bars block h-4 w-full ${runs ? 'text-teal' : 'text-slate opacity-40'}`}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d={barsPath({
              spans,
              span,
            })}
            fill="currentColor"
          />
        </svg>
      </span>
    </>
  )

  return opens ? (
    <Button
      className={`${place} w-full gap-0 rounded-none border-0 px-0 hover:underline`}
      aria-label={`Open ${title}`}
      onClick={() => open({ opens })}
    >{line}
    </Button>
  ) : <div className={place}>{line}</div>
})

export function RanRows({
  ran: {
    rows,
    span,
  },
  heading,
  running,
  pale,
  open,
}: {
  ran: RanView
  heading: string
  running: ShownRow[]
  pale: boolean
  open: OpenRow
}) {
  const runningNow = new Set(running)

  return (
    <ul className={pale ? 'opacity-40' : ''} aria-label={heading}>
      {rows.map(row => (
        <li key={row.id} className="border-t border-subtle skip-offscreen-row">
          <RanLine
            row={row}
            span={span}
            runs={runningNow.has(row)}
            open={open}
          />
        </li>
      ))}
    </ul>
  )
}
