import { useMemo } from 'react'
import type { RanRow } from '#machines/model.ts'
import type { Command } from '#web-app/connection.ts'
import type { RangeId, Span } from './ranges.ts'
import { useLastShown, usePages } from './use-pages.ts'

// The strip of bars is never wider than this in pixels, so a shorter pause cannot be seen.
const PARTS = 1000

export interface ShownRow extends Pick<RanRow, 'id' | 'title' | 'opens'> {
  spans: Span[]
}

export interface RanView {
  span: Span
  rows: ShownRow[]
}

const lengthOf = ({ row }: { row: ShownRow }) => row.spans.reduce(
  (
    sum,
    span,
  ) => sum + span.to - span.from,
  0,
)

function viewOf({
  span,
  answers,
}: {
  span: Span
  answers: (RanRow[] | undefined)[]
}): RanView | undefined {
  if (answers.every(answer => !answer)) {
    return undefined
  }

  const rows = new Map<string, ShownRow>()

  for (const {
    id,
    title,
    opens,
    spans,
  } of answers.flatMap(answer => answer ?? [])) {
    const inView = spans.map(({
      from,
      to,
    }) => ({
      from: Math.max(
        Date.parse(from),
        span.from,
      ),
      to: Math.min(
        Date.parse(to),
        span.to,
      ),
    })).filter(({
      from,
      to,
    }) => from < to)

    if (inView.length) {
      rows.set(
        id,
        {
          id,
          title,
          opens,
          spans: [
            ...rows.get(id)?.spans ?? [],
            ...inView,
          ],
        },
      )
    }
  }

  return {
    span,
    rows: [...rows.values()].sort((
      a,
      b,
    ) => lengthOf({ row: b }) - lengthOf({ row: a })),
  }
}

export function useRan({
  command,
  address,
  range,
  back = 0,
}: {
  command: Command
  address: string
  range: RangeId
  back?: number
}): {
  ran?: RanView
  pale: boolean
} {
  const {
    span,
    answers,
  } = usePages<RanRow[]>({
    command,
    address,
    range,
    back,
    parts: PARTS,
    wanted: 'ran',
  })
  const view = useMemo(
    () => viewOf({
      span,
      answers,
    }),
    [
      answers,
      span,
    ],
  )
  const {
    value,
    pale,
  } = useLastShown({
    value: view,
    address,
    range,
  })

  return {
    ran: value,
    pale,
  }
}
