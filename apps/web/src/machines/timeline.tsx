import type { ReactNode } from 'react'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { RanRows, runningAt, runningText } from './ran-rows.tsx'
import { momentIn, momentText, type RangeId, type Span, type TimeMark } from './ranges.ts'
import type { RowActions } from './row-details.tsx'
import { usePointerTime } from './use-pointer-time.ts'
import type { RanView } from './use-ran.ts'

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

export function Timeline({
  span,
  marks,
  range,
  pale = false,
  at,
  setAt,
  drag,
  ran,
  ranPale,
  loadMore,
  loadAll,
  rowActions,
  children,
}: {
  span: Span
  marks: TimeMark[]
  range: RangeId
  pale?: boolean
  at?: number
  setAt({ at }: { at: number }): void
  drag?({ ms }: { ms: number }): void
  ran?: RanView
  ranPale: boolean
  loadMore(): void
  loadAll({ wanted }: { wanted: boolean }): void
  rowActions: RowActions
  children?: ReactNode
}) {
  const pointer = usePointerTime({
    span,
    show: setAt,
    drag,
  })
  const chosen = momentIn({
    at,
    span,
  })
  const place = chosen === undefined ? 100 : (chosen - span.from) / (span.to - span.from) * 100
  const time = chosen === undefined ? 'Now' : momentText({
    at: chosen,
    range,
  })
  const rows = ran?.rows ?? []
  const shownAt = chosen ?? span.to - 1
  const running = runningAt({
    rows,
    at: shownAt,
  })
  const count = ran && rows.length ? runningText({
    counted: ran.counted,
    at: shownAt,
  }) : undefined
  const momentLine = count === undefined ? time : `${time} · ${count}`

  return (
    <div
      ref={pointer.plots}
      className={`machine-charts relative ${pale ? 'opacity-40' : ''} ${drag ? 'cursor-grab active:cursor-grabbing' : ''}`}
      {...pointer.handlers}
    >
      {children}
      <TimeAxis marks={marks} />
      <div className="mb-1.5 grid grid-cols-machine-chart items-baseline max-phone:grid-cols-machine-chart-phone">
        {rows.length > 0 && <h4 className="eyebrow max-phone:col-span-full">What ran here</h4>}
        <span className="machine-moment-time col-start-3 text-meta text-muted tabular-nums max-phone:col-start-2">{momentLine}</span>
      </div>
      {ran && (
        <RanRows
          ran={ran}
          loadMore={loadMore}
          loadAll={loadAll}
          running={running}
          pale={ranPale && !pale}
          at={shownAt}
          range={range}
          actions={rowActions}
        />
      )}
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
