import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { RowActions } from './row-details.tsx'
import { timeMarks, type RangeId } from './ranges.ts'
import { Timeline } from './timeline.tsx'
import { useRan } from './use-ran.ts'

export function RanHere({
  command,
  address,
  range,
  rowActions,
}: {
  command: Command
  address: string
  range: RangeId
  rowActions: RowActions
}) {
  const {
    ran,
    pale,
    loadMore,
    loadAll,
  } = useRan({
    command,
    address,
    range,
  })
  const [
    at,
    setAt,
  ] = useState<number>()

  if (!ran?.rows.length) {
    return null
  }

  return (
    <section className="mt-3 border-t border-line pt-3">
      <h4 className="mb-5 text-chat font-bold">This machine</h4>
      <Timeline
        span={ran.span}
        marks={timeMarks({
          span: ran.span,
          range,
        })}
        range={range}
        at={at}
        setAt={({ at: moment }) => setAt(moment)}
        ran={ran}
        ranPale={pale}
        loadMore={loadMore}
        loadAll={loadAll}
        rowActions={rowActions}
      />
    </section>
  )
}
