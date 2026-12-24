import { useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { OpenRow } from './ran-rows.tsx'
import { timeMarks, type RangeId } from './ranges.ts'
import { Timeline } from './timeline.tsx'
import { useRan } from './use-ran.ts'

// Without othrys-vitals there are no readings, but Othrys still knows when its own agents worked here.
export function RanHere({
  command,
  address,
  range,
  openRow,
}: {
  command: Command
  address: string
  range: RangeId
  openRow: OpenRow
}) {
  const {
    ran,
    pale,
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
      heading="What ran on this machine"
      open={openRow}
    />
  )
}
