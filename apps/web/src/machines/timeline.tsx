import { useState, type ReactNode } from 'react'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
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
  steps,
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
  steps?: Span[]
}) {
  const [
    pin,
    setPin,
  ] = useState<{
    range: RangeId
    at: number
  }>()

  if (pin && pin.range !== range) {
    setPin(undefined)
  }

  const pinned = pin?.range === range ? pin.at : undefined
  const counted = ran?.counted
  const countedWidth = counted ? (counted.to - counted.from) / counted.all.length : 0
  const available = steps ?? Array.from(
    { length: counted?.all.length ?? 0 },
    (
      _,
      index,
    ) => ({
      from: (counted?.from ?? 0) + index * countedWidth,
      to: (counted?.from ?? 0) + (index + 1) * countedWidth,
    }),
  )
  const stepAt = ({ at: time }: { at: number }) => available.find(
    step => step.from <= time && time < step.to,
  )

  const release = () => {
    setPin(undefined)
    setAt({ at: span.to })
  }

  const pinAt = ({ at: time }: { at: number }) => {
    setPin({
      range,
      at: time,
    })
    setAt({ at: time })
  }

  const pick = ({ at: time }: { at: number }) => {
    const step = stepAt({ at: time })

    if (!step) {
      return
    }

    if (pinned !== undefined && stepAt({ at: pinned }) === step) {
      release()

      return
    }

    pinAt({ at: time })
  }

  const pointer = usePointerTime({
    span,
    show: ({ at: time }) => {
      if (pinned === undefined) {
        setAt({ at: time })
      }
    },
    pick,
    drag,
  })
  const chosen = pinned ?? momentIn({
    at,
    span,
  })
  const place = chosen === undefined ? 100 : Math.min(
    100,
    Math.max(
      0,
      (chosen - span.from) / (span.to - span.from) * 100,
    ),
  )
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
      tabIndex={0}
      role="group"
      aria-label="Timeline"
      data-pinned-at={pinned}
      onKeyDownCapture={event => {
        if (event.key === 'Escape' && pinned !== undefined) {
          event.preventDefault()
          event.stopPropagation()
          release()

          return
        }

        if (event.target !== event.currentTarget || ![
          'ArrowLeft',
          'ArrowRight',
        ].includes(event.key)) {
          return
        }

        event.preventDefault()
        const from = pinned ?? at ?? span.to - 1
        const current = available.findIndex(step => step.from <= from && from < step.to)
        const index = Math.max(
          0,
          Math.min(
            available.length - 1,
            current + (event.key === 'ArrowLeft' ? -1 : 1),
          ),
        )
        const step = available[index]

        if (step) {
          pinAt({ at: (step.from + step.to) / 2 })
        }
      }}
    >
      {children}
      <TimeAxis marks={marks} />
      <div className="mb-1.5 grid grid-cols-machine-chart items-baseline max-phone:grid-cols-machine-chart-phone">
        {rows.length > 0 && <h4 className="eyebrow max-phone:col-span-full">What ran here</h4>}
        <span className="machine-moment-time col-start-3 inline-flex min-h-7 items-center gap-1 text-meta text-muted tabular-nums max-phone:col-start-2">
          {momentLine}
          {pinned !== undefined && (
            <IconButton
              icon="close"
              size="small"
              label="Unpin time"
              onClick={release}
            />
          )}
        </span>
      </div>
      {ran && (
        <RanRows
          ran={ran}
          pinned={pinned !== undefined}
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
            className={`machine-moment h-full w-full border-l-2 ${pinned !== undefined ? 'border-gold' : 'border-ink opacity-55'}`}
            style={runtimeStyle({ transform: `translateX(calc(${place}% - 2px))` })}
          />
        </div>
      </div>
    </div>
  )
}
