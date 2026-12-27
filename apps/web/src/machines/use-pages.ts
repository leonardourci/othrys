import { useEffect, useMemo, useRef, useState } from 'react'
import type { Machine, MachineHistory } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { failureText } from '#web-accounts/account-row.tsx'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { useNewestMinute } from './newest-minute.ts'
import { rangeOf, type RangeId, type Span } from './ranges.ts'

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

async function readHistory({
  command,
  address,
  page,
  parts,
  last,
}: {
  command: Command
  address: string
  page: Span
  parts: number
  last?: string
}): Promise<MachineHistory> {
  const ask = ({ args }: { args: string[] }) => command({
    name: 'machines',
    args: [
      '--address',
      address,
      '--points',
      String(parts),
      ...args,
    ],
  })

  const to = new Date(page.to).toISOString()

  if (last !== undefined) {
    const { machines } = await ask({
      args: [
        '--last',
        last,
        '--to',
        to,
      ],
    }) as unknown as { machines: Machine[] }

    if (machines[0]?.history) {
      return machines[0].history
    }
  }

  const { history } = await ask({
    args: [
      '--from',
      new Date(page.from).toISOString(),
      '--to',
      to,
    ],
  })

  return history as MachineHistory
}

export function usePages({
  command,
  address,
  range,
  back,
  parts,
}: {
  command: Command
  address: string
  range: RangeId
  back: number
  parts: number
}): {
  span: Span
  pages: Span[]
  answers: (MachineHistory | undefined)[]
  error?: string
} {
  const newest = useNewestMinute({ range })
  const [
    known,
    setKnown,
  ] = useState<ReadonlyMap<string, MachineHistory>>(new Map())
  const [
    error,
    setError,
  ] = useState<string>()
  const asked = useRef(new Set<string>())
  const moves = range !== 'all'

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
        readHistory({
          command,
          address,
          page,
          parts,
          last: moves ? rangeOf({ id: range }).last : undefined,
        }).then(
          history => {
            setKnown(old => new Map(moves ? [] : old).set(
              key,
              history,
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
      range,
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

export const lastShownKey = ({
  what,
  address,
  range,
}: {
  what: string
  address: string
  range: RangeId
}) => `machine:${what}:${address}:${range}`

export function useLastShown<T>({
  value,
  fallback,
  address,
  range,
  back = 0,
  what,
}: {
  value?: T
  fallback?: T
  address: string
  range: RangeId
  back?: number
  what: string
}): {
  value?: T
  pale: boolean
} {
  const key = lastShownKey({
    what,
    address,
    range,
  })
  const newest = useReceivedValue<T>({ key })
  const [
    shown,
    setShown,
  ] = useState<{
    address: string
    range: RangeId
    value: T
  }>()

  const drawn = shown?.address === address ? shown : undefined
  const opened = newest && {
    range,
    value: newest,
  }
  const last = drawn?.range === range ? drawn : opened ?? drawn
  const received = value ?? (last?.range === range ? undefined : fallback)

  if (received && received !== shown?.value) {
    setShown({
      address,
      range,
      value: received,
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

  return {
    value: received ?? last?.value,
    pale: !received && (last?.range !== range || range === 'all'),
  }
}
