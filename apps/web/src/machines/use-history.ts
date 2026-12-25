import { useEffect, useMemo } from 'react'
import type { HistoryPoint, MachineHistory } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { MINUTE_MS, type RangeId, type Span } from './ranges.ts'
import type { NoteWatched } from './use-machines.ts'
import { useLastShown, usePages } from './use-pages.ts'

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
  noteWatched,
}: {
  command: Command
  address: string
  range: RangeId
  points: number
  back?: number
  noteWatched: NoteWatched
}): {
  view?: HistoryView
  pale: boolean
  error?: string
} {
  const {
    span,
    pages,
    answers,
    error,
  } = usePages<MachineHistory>({
    command,
    address,
    range,
    back,
    parts: points,
    wanted: 'history',
  })
  const view = useMemo(
    () => viewOf({
      span,
      pages,
      answers,
    }),
    [
      answers,
      pages,
      span,
    ],
  )
  const answered = view !== undefined
  const since = view?.since ?? null

  useEffect(
    () => {
      if (answered) {
        noteWatched({
          address,
          since,
        })
      }
    },
    [
      address,
      answered,
      noteWatched,
      since,
    ],
  )

  const shown = useLastShown({
    value: view,
    address,
    range,
    back,
    what: `history:${points}`,
  })

  return {
    view: shown.value,
    pale: shown.pale,
    error: view ? undefined : error,
  }
}
