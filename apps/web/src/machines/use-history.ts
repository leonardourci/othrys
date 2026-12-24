import { useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryPoint, MachineHistory } from '#machines/model.ts'
import type { Command } from '#web-app/connection.ts'
import { failureText } from '#web-models/account-row.tsx'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { MINUTE_MS, rangeOf, type RangeId, type Span } from './ranges.ts'

export interface ShownPoint extends HistoryPoint {
  from: number
  to: number
}

export interface HistoryView {
  span: Span
  points: ShownPoint[]
  loading: Span[]
  hottest?: {
    at: number
    celsius: number
  }
  hot: {
    times: number
    minutes: number
    first?: number
  }
  since?: number
}

const minuteNow = () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS

function pagesOf({
  range,
  newest,
  back,
}: {
  range: RangeId
  newest: number
  back: number
}): Span[] {
  const length = rangeOf({ id: range }).ms
  const first = Math.floor(back / length)
  const last = Math.ceil((back + length) / length) - 1

  return Array.from(
    { length: last - first + 1 },
    (
      _,
      index,
    ) => ({
      from: newest - (first + index + 1) * length,
      to: newest - (first + index) * length,
    }),
  ).reverse()
}

function shownPoints({ histories }: { histories: MachineHistory[] }): ShownPoint[] {
  return histories.flatMap(({ points }) => {
    const starts = points.map(point => Date.parse(point.at))
    const steps = starts.slice(1).map((
      start,
      index,
    ) => start - starts[index]!)
    const step = Math.max(
      MINUTE_MS,
      steps.length ? Math.min(...steps) : 0,
    )

    return points.map((
      point,
      index,
    ) => ({
      ...point,
      from: starts[index]!,
      to: starts[index]! + step,
    }))
  })
}

function factsOf({ points }: { points: ShownPoint[] }): Pick<HistoryView, 'hottest' | 'hot'> {
  const hot: HistoryView['hot'] = {
    times: 0,
    minutes: 0,
  }
  let hottest: HistoryView['hottest']
  let wasHot = false

  for (const point of points) {
    const celsius = point.heat.mostCelsius
    const minutes = point.heat.hotMinutes ?? 0

    if (celsius !== null && celsius > (hottest?.celsius ?? -Infinity)) {
      hottest = {
        at: point.from,
        celsius,
      }
    }

    if (minutes > 0) {
      hot.first ??= point.from
      hot.minutes += minutes
      hot.times += wasHot ? 0 : 1
    }

    wasHot = minutes > 0
  }

  return {
    hottest,
    hot,
  }
}

function savedFacts({ history }: { history: MachineHistory }): Pick<HistoryView, 'hottest' | 'hot'> {
  return {
    hottest: history.hottest ? {
      at: Date.parse(history.hottest.at),
      celsius: history.hottest.celsius,
    } : undefined,
    hot: {
      times: history.hot.times,
      minutes: history.hot.minutes,
      first: history.hot.first === null ? undefined : Date.parse(history.hot.first),
    },
  }
}

function viewOf({
  span,
  pages,
  answers,
}: {
  span: Span
  pages: Span[]
  answers: (MachineHistory | undefined)[]
}): HistoryView | undefined {
  const histories = answers.filter(history => history !== undefined)
  const [history] = histories

  if (!history) {
    return undefined
  }

  const points = shownPoints({ histories })
    .filter(point => point.to > span.from && point.from < span.to)
  const facts = pages.length === 1 ? savedFacts({ history }) : factsOf({ points })

  return {
    span,
    points,
    loading: pages.filter((
      _,
      index,
    ) => !answers[index]),
    ...facts,
    since: history.since === null ? undefined : Date.parse(history.since),
  }
}

export function useHistory({
  command,
  address,
  range,
  points,
  back = 0,
}: {
  command: Command
  address: string
  range: RangeId
  points: number
  back?: number
}): {
  view?: HistoryView
  pale: boolean
  error?: string
} {
  const [
    newest,
    setNewest,
  ] = useState(minuteNow)
  const [
    histories,
    setHistories,
  ] = useState<ReadonlyMap<string, MachineHistory>>(new Map())
  const [
    shown,
    setShown,
  ] = useState<{
    address: string
    range: RangeId
    view: HistoryView
  }>()
  const [
    error,
    setError,
  ] = useState<string>()
  const asked = useRef(new Set<string>())
  const moves = range !== 'all'

  useEffect(
    () => {
      if (!moves) {
        return
      }

      const timer = setInterval(
        () => setNewest(minuteNow()),
        MINUTE_MS,
      )

      return () => clearInterval(timer)
    },
    [moves],
  )

  const wanted = useMemo(
    () => pagesOf({
      range,
      newest,
      back,
    }).map(page => ({
      page,
      key: `${address} ${page.from} ${page.to}`,
    })),
    [
      address,
      back,
      newest,
      range,
    ],
  )

  useEffect(
    () => {
      for (const {
        page,
        key,
      } of wanted) {
        if (histories.has(key) || asked.current.has(key)) {
          continue
        }

        asked.current.add(key)
        command({
          name: 'machines',
          args: [
            '--address',
            address,
            '--from',
            new Date(page.from).toISOString(),
            '--to',
            new Date(page.to).toISOString(),
            '--points',
            String(points),
          ],
        }).then(
          ({ history }) => {
            setHistories(old => new Map(moves ? [] : old).set(
              key,
              history as MachineHistory,
            ))
            setError(undefined)
          },
          (failure: unknown) => setError(failureText({ error: failure })),
        )
          .finally(() => asked.current.delete(key))
      }
    },
    [
      address,
      command,
      histories,
      moves,
      points,
      wanted,
    ],
  )

  const view = useMemo(
    () => viewOf({
      span: {
        from: newest - back - rangeOf({ id: range }).ms,
        to: newest - back,
      },
      pages: wanted.map(({ page }) => page),
      answers: wanted.map(({ key }) => histories.get(key)),
    }),
    [
      back,
      histories,
      newest,
      range,
      wanted,
    ],
  )

  const lastViewKey = `machine-history:${address}:${points}:${range}`
  const lastView = useReceivedValue<HistoryView>({ key: lastViewKey })
  useEffect(
    () => {
      if (view && back === 0) {
        receiveValue({
          key: lastViewKey,
          value: view,
        })
      }
    },
    [
      back,
      lastViewKey,
      view,
    ],
  )

  if (view && view !== shown?.view) {
    setShown({
      address,
      range,
      view,
    })
  }

  const opened = lastView && {
    range,
    view: lastView,
  }
  const drawn = shown?.address === address ? shown : undefined
  const last = drawn?.range === range ? drawn : opened ?? drawn

  return {
    view: view ?? last?.view,
    pale: !view && (last?.range !== range || !moves),
    error: view ? undefined : error,
  }
}
