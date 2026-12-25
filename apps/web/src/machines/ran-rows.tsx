import { Fragment, memo, useState } from 'react'
import { useStableActions } from '#web-shared/stable.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { WhenSeen } from '#web-shared/ui/when-seen.tsx'
import { placeIn, WIDTH } from './chart.tsx'
import type { RangeId, Span } from './ranges.ts'
import { RowDetails, type RowActions } from './row-details.tsx'
import { clickedTime } from './use-pointer-time.ts'
import type { RanView, ShownRow } from './use-ran.ts'

const HEIGHT = 16
const BAR_TOP = 2
const BAR_LEAST_WIDTH = 3

type PickRow = ({
  id,
  clicked,
}: {
  id: string
  clicked?: number
}) => void

export const runningAt = ({
  rows,
  at,
}: {
  rows: ShownRow[]
  at: number
}) => rows.filter(row => row.spans.some(span => span.from <= at && at < span.to))

export function runningText({
  counted: {
    from,
    to,
    all,
    tasks,
  },
  at,
}: {
  counted: RanView['counted']
  at: number
}): string | undefined {
  const part = Math.floor((at - from) / (to - from) * all.length)
  const count = all[part]

  if (count === undefined || count !== tasks[part]) {
    return count === undefined ? undefined : `${count} running`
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
    id,
    title,
    opens,
    spans,
  },
  span,
  runs,
  picked,
  pick,
}: {
  row: ShownRow
  span: Span
  runs: boolean
  picked: boolean
  pick: PickRow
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
      aria-expanded={picked}
      onClick={({
        target,
        clientX,
      }) => pick({
        id,
        clicked: clickedTime({
          target,
          clientX,
          span,
        }),
      })}
    >{line}
    </Button>
  ) : <div className={place}>{line}</div>
})

export function RanRows({
  ran: {
    rows,
    span,
    hasMore,
  },
  loadMore,
  running,
  pale,
  at,
  range,
  actions,
}: {
  ran: RanView
  loadMore(): void
  running: ShownRow[]
  pale: boolean
  at: number
  range: RangeId
  actions: RowActions
}) {
  const [
    picked,
    setPicked,
  ] = useState<{
    id: string
    at: number
  }>()
  const { pick } = useStableActions<{ pick: PickRow }>({
    actions: {
      pick: ({
        id,
        clicked,
      }) => {
        const closes = clicked === undefined && picked?.id === id
        setPicked(closes ? undefined : {
          id,
          at: clicked ?? at,
        })
      },
    },
  })
  const runningNow = new Set(running)

  return (
    <ul className={pale ? 'opacity-40' : ''} aria-label="What ran here">
      {rows.map(row => (
        <Fragment key={row.id}>
          <li className="border-t border-subtle skip-offscreen-row">
            <RanLine
              row={row}
              span={span}
              runs={runningNow.has(row)}
              picked={picked?.id === row.id}
              pick={pick}
            />
          </li>
          {row.opens && picked?.id === row.id && (
            <li className="relative z-1">
              <RowDetails
                title={row.title}
                opens={row.opens}
                spans={row.spans}
                span={span}
                at={picked.at}
                range={range}
                actions={actions}
              />
            </li>
          )}
        </Fragment>
      ))}
      {hasMore && <li key={`more ${rows.length}`}><WhenSeen load={loadMore} /></li>}
    </ul>
  )
}
