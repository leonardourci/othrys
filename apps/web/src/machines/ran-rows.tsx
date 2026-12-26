import { Fragment, memo, useEffect, useMemo, useState } from 'react'
import { filterRows, prepareRow, type Range } from '#chat/suggestion-matches.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { MatchedText } from '#web-shared/ui/matched-text.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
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
  domId,
  marked,
  ranges,
}: {
  domId: string
  marked: boolean
  ranges: Range[]
  row: ShownRow
  span: Span
  runs: boolean
  picked: boolean
  pick: PickRow
}) => {
  const place = 'ran-row grid! min-h-7.5 grid-cols-machine-chart items-center py-1.25 max-phone:grid-cols-machine-chart-phone'
  const line = (
    <>
      <span className={`block truncate text-left text-meta max-phone:col-span-full ${runs ? 'font-bold text-ink' : 'font-normal text-muted'} [&_mark]:bg-gold-wash [&_mark]:text-inherit`}><MatchedText text={title} ranges={ranges} /></span>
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
      id={domId}
      className={`${place} w-full gap-0 rounded-none border-0 px-0 hover:underline ${marked ? 'bg-hover' : ''}`}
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
  ) : <div id={domId} className={`${place} ${marked ? 'bg-hover' : ''}`}>{line}</div>
})

export function RanRows({
  ran: {
    rows,
    span,
    hasMore,
  },
  loadMore,
  loadAll,
  running,
  pinned,
  pale,
  at,
  range,
  actions,
}: {
  ran: RanView
  loadMore(): void
  loadAll({ wanted }: { wanted: boolean }): void
  running: ShownRow[]
  pinned: boolean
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
  const search = useListSearch()
  const searching = search.query.trim() !== ''
  const wanted = searching || pinned
  const waits = wanted && hasMore
  useEffect(
    () => {
      loadAll({ wanted })

      return () => loadAll({ wanted: false })
    },
    [
      loadAll,
      wanted,
    ],
  )
  const prepared = useMemo(
    () => (pinned ? running : rows).map(item => prepareRow({ item })),
    [
      rows,
      pinned,
      running,
    ],
  )
  const found = useMemo(
    () => filterRows({
      rows: prepared,
      query: waits ? '' : search.query,
    }),
    [
      prepared,
      search.query,
      waits,
    ],
  )

  const openRow = ({ index }: { index: number }) => {
    const { item } = found[index]!.row

    if (item.opens) {
      pick({ id: item.id })
    }
  }

  if (!rows.length) {
    return null
  }

  const keepsPageHeightWhileSearching = search.query ? 'min-h-dialog-height' : ''

  return (
    <div className={keepsPageHeightWhileSearching}>
      <SearchedList
        label="Search what ran here"
        search={search}
        hits={found.length}
        pending={waits}
        inline
        open={openRow}
      >
        <ul className={pale ? 'opacity-40' : ''} aria-label="What ran here">
          {found.map((
            {
              row: { item: row },
              ranges,
            },
            index,
          ) => (
            <Fragment key={row.id}>
              <li className="border-t border-subtle skip-offscreen-row">
                <RanLine
                  domId={search.row({ index }).id}
                  marked={index === search.marked}
                  ranges={ranges}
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
          {hasMore && !searching && <li key={`more ${rows.length}`}><WhenSeen load={loadMore} /></li>}
        </ul>
      </SearchedList>
    </div>
  )
}
