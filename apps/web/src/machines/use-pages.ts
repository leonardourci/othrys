import { useEffect, useMemo, useRef, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import { failureText } from '#web-models/account-row.tsx'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { MINUTE_MS, rangeOf, type RangeId, type Span } from './ranges.ts'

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

const keyOf = ({
  address,
  page,
}: {
  address: string
  page: Span
}) => `${address} ${page.from} ${page.to}`

export function usePages<T>({
  command,
  address,
  range,
  back,
  parts,
  wanted,
}: {
  command: Command
  address: string
  range: RangeId
  back: number
  parts: number
  wanted: 'history' | 'ran'
}): {
  span: Span
  pages: Span[]
  answers: (T | undefined)[]
  error?: string
} {
  const [
    newest,
    setNewest,
  ] = useState(minuteNow)
  const [
    known,
    setKnown,
  ] = useState<ReadonlyMap<string, T>>(new Map())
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

  const span = useMemo(
    () => ({
      from: newest - back - rangeOf({ id: range }).ms,
      to: newest - back,
    }),
    [
      back,
      newest,
      range,
    ],
  )
  const pages = useMemo(
    () => pagesOf({
      range,
      newest,
      back,
    }),
    [
      back,
      newest,
      range,
    ],
  )

  useEffect(
    () => {
      for (const page of pages) {
        const key = keyOf({
          address,
          page,
        })

        if (known.has(key) || asked.current.has(key)) {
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
            String(parts),
            ...(wanted === 'ran' ? ['--ran'] : []),
          ],
        }).then(
          answer => {
            setKnown(old => new Map(moves ? [] : old).set(
              key,
              answer[wanted] as T,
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
      known,
      moves,
      pages,
      parts,
      wanted,
    ],
  )

  const answers = useMemo(
    () => pages.map(page => known.get(keyOf({
      address,
      page,
    }))),
    [
      address,
      known,
      pages,
    ],
  )

  return {
    span,
    pages,
    answers,
    error,
  }
}

export function useLastShown<T>({
  value,
  address,
  range,
  back = 0,
  what,
}: {
  value?: T
  address: string
  range: RangeId
  back?: number
  // Names what is shown, so its newest value stays for the next opening.
  what: string
}): {
  value?: T
  pale: boolean
} {
  const key = `machine:${what}:${address}:${range}`
  const newest = useReceivedValue<T>({ key })
  const [
    shown,
    setShown,
  ] = useState<{
    address: string
    range: RangeId
    value: T
  }>()

  if (value && value !== shown?.value) {
    setShown({
      address,
      range,
      value,
    })
  }

  useEffect(
    () => {
      if (value && back === 0) {
        receiveValue({
          key,
          value,
        })
      }
    },
    [
      back,
      key,
      value,
    ],
  )

  const drawn = shown?.address === address ? shown : undefined
  const opened = newest && {
    range,
    value: newest,
  }
  const last = drawn?.range === range ? drawn : opened ?? drawn

  return {
    value: value ?? last?.value,
    pale: !value && (last?.range !== range || range === 'all'),
  }
}
