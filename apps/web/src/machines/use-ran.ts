import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RanAnswer, RanRow } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue } from '#web-shared/cached-list.ts'
import { useNewestMinute } from './newest-minute.ts'
import { rangeOf, RANGES, type RangeId, type Span } from './ranges.ts'
import { lastShownKey, useLastShown } from './use-pages.ts'

const PARTS = 500
const ROWS_FIRST = 20
const MORE_ROWS = 40
const ALL_ROWS = Number.MAX_SAFE_INTEGER
const PAUSE_WHILE_DRAGGING_MS = 150

export interface ShownRow extends Pick<RanRow, 'id' | 'title' | 'opens'> {
  spans: Span[]
}

export interface RanView {
  span: Span
  rows: ShownRow[]
  hasMore: boolean
  counted: Span & NonNullable<RanAnswer['running']>
}

interface Answered {
  address: string
  span: Span
  answer: RanAnswer
}

const lengthOf = ({ span }: Answered) => span.to - span.from

function rowsIn({
  rows,
  span,
}: {
  rows: RanRow[]
  span: Span
}): ShownRow[] {
  return rows.map(({
    id,
    title,
    opens,
    spans,
  }) => ({
    id,
    title,
    opens,
    spans: spans.map(({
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
    }) => from < to),
  })).filter(({ spans }) => spans.length)
}

function viewOf({
  answered: {
    answer: {
      ran,
      total,
      running = {
        all: [],
        tasks: [],
      },
    },
    span: asked,
  },
  span,
}: {
  answered: Answered
  span: Span
}): RanView {
  return {
    span,
    rows: rowsIn({
      rows: ran,
      span,
    }),
    hasMore: ran.length < total,
    counted: {
      ...asked,
      ...running,
    },
  }
}

async function askRan({
  command,
  address,
  span,
  most,
}: {
  command: Command
  address: string
  span: Span
  most: number
}): Promise<Answered> {
  const answer = await command({
    name: 'machines',
    args: [
      '--address',
      address,
      '--from',
      new Date(span.from).toISOString(),
      '--to',
      new Date(span.to).toISOString(),
      '--points',
      String(PARTS),
      '--ran',
      '--rows',
      String(most),
    ],
  }) as unknown as RanAnswer

  return {
    address,
    span,
    answer,
  }
}

const RAN = 'ran'

const keepLastRows = () => undefined

const storedAs = ({ range }: { range: RangeId }) => range === 'all' ? 'month' : range

export async function readRanAhead({
  command,
  address,
  newest,
  ranges,
}: {
  command: Command
  address: string
  newest: number
  ranges: RangeId[]
}): Promise<void> {
  for (const range of ranges) {
    const span = {
      from: newest - rangeOf({ id: range }).ms,
      to: newest,
    }
    const answered = await askRan({
      command,
      address,
      span,
      most: ROWS_FIRST,
    })
    receiveValue({
      key: lastShownKey({
        what: RAN,
        address,
        range: storedAs({ range }),
      }),
      value: viewOf({
        answered,
        span,
      }),
    })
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
  loadMore(): void
  loadAll({ wanted }: { wanted: boolean }): void
} {
  const newest = useNewestMinute({ range })
  const [
    seen,
    setSeen,
  ] = useState(ROWS_FIRST)
  const [
    wantsAll,
    setWantsAll,
  ] = useState(false)
  const most = wantsAll ? ALL_ROWS : seen
  const [
    answered,
    setAnswered,
  ] = useState<Answered>()
  const loadMore = useCallback(
    () => setSeen(old => old + MORE_ROWS),
    [],
  )
  const loadAll = useCallback(
    ({ wanted }: { wanted: boolean }) => setWantsAll(wanted),
    [],
  )
  const lastQuestion = useRef({
    at: 0,
    number: 0,
  })
  const lastAnswer = useRef(0)
  const to = newest - back
  const from = to - rangeOf({ id: range }).ms

  useEffect(
    () => {
      const ask = async () => {
        const number = lastQuestion.current.number + 1
        lastQuestion.current = {
          at: Date.now(),
          number,
        }

        const next = await askRan({
          command,
          address,
          span: {
            from,
            to,
          },
          most,
        }).catch(keepLastRows)

        if (next && number > lastAnswer.current) {
          lastAnswer.current = number
          setAnswered(next)
        }
      }

      const timer = setTimeout(
        () => void ask(),
        back === 0 ? 0 : Math.max(
          0,
          lastQuestion.current.at + PAUSE_WHILE_DRAGGING_MS - Date.now(),
        ),
      )

      return () => clearTimeout(timer)
    },
    [
      address,
      back,
      command,
      from,
      most,
      to,
    ],
  )

  const readAheadFor = useRef<string>(undefined)
  const answers = answered?.address === address
  useEffect(
    () => {
      if (answers && back === 0 && readAheadFor.current !== address) {
        readAheadFor.current = address
        void readRanAhead({
          command,
          address,
          newest,
          ranges: RANGES.map(({ value }) => value).filter(value => value !== 'all' && value !== range),
        }).catch(() => undefined)
      }
    },
    [
      address,
      answers,
      back,
      command,
      newest,
      range,
    ],
  )

  const view = useMemo(
    () => answered?.address === address && lengthOf(answered) === to - from ? viewOf({
      answered,
      span: {
        from,
        to,
      },
    }) : undefined,
    [
      address,
      answered,
      from,
      to,
    ],
  )
  const {
    value,
    pale,
  } = useLastShown({
    value: view,
    address,
    range: back === 0 ? storedAs({ range }) : range,
    back,
    what: RAN,
  })

  return {
    ran: value,
    pale,
    loadMore,
    loadAll,
  }
}
