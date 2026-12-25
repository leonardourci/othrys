import { useEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'
import { UPDATES_PAGE } from '#tasks/updates.ts'
import { withNewest, withOlder, type UpdatesList, type UpdatesRead } from './updates-paging.ts'

const LIVE_REFRESH_DEBOUNCE_MS = 300

export type CardUpdates = {
  list: UpdatesList | undefined
  loading: boolean
  error: string | undefined
  retry(): void
  loadOlder(): void
}

export function useCardUpdates({
  task,
  command,
  connected,
  through,
}: {
  task: string
  command: Command
  connected: boolean
  through: number
}): CardUpdates {
  const key = `card-updates:${task}`
  const list = useReceivedValue<UpdatesList>({ key })
  const [
    error,
    setError,
  ] = useState<string>()
  const [
    loading,
    setLoading,
  ] = useState(true)
  const [
    attempt,
    setAttempt,
  ] = useState(0)
  const latest = useRef<{
    task: string
    list?: UpdatesList
  }>({
    task,
    list,
  })
  const readingOlder = useRef(false)
  const [
    loadingMissed,
    setLoadingMissed,
  ] = useState(false)
  const [
    loadingOlder,
    setLoadingOlder,
  ] = useState(false)
  const [
    olderFailure,
    setOlderFailure,
  ] = useState<{
    task: string
    message: string
  }>()
  const olderError = olderFailure?.task === task ? olderFailure.message : undefined

  const read = async ({ before }: { before?: number }) => {
    const args = [
      'updates',
      task,
      '--limit',
      String(UPDATES_PAGE),
    ]

    if (before !== undefined) {
      args.push(
        '--before',
        String(before),
      )
    }

    const receipt = await command({
      name: 'task',
      args,
    })
    const page = receipt as unknown as UpdatesRead

    if (before !== undefined && page.older !== undefined && page.older >= before) {
      throw new Error('The update history cursor did not advance')
    }

    return page
  }

  const publish = ({ list }: { list: UpdatesList }) => {
    latest.current = {
      task,
      list,
    }
    receiveValue({
      key,
      value: list,
    })
  }

  const loadOlder = async () => {
    const before = latest.current.task === task ? latest.current.list?.older : undefined

    if (!connected || before === undefined || readingOlder.current) {
      return
    }

    readingOlder.current = true
    setOlderFailure(undefined)
    setLoadingOlder(true)

    try {
      const older = await read({ before })
      const held = latest.current

      if (held.task === task && held.list?.older === before) {
        publish({
          list: withOlder({
            list: held.list,
            read: older,
          }),
        })
      }
    } catch (failure) {
      const held = latest.current

      if (held.task === task && held.list?.older === before) {
        setOlderFailure({
          task,
          message: (failure as Error).message,
        })
      }
    } finally {
      readingOlder.current = false
      setLoadingOlder(false)
    }
  }

  useEffect(
    () => {
      if (!connected) {
        return
      }

      let cancelled = false

      if (latest.current.task !== task) {
        latest.current = {
          task,
          list,
        }
      }

      const previous = latest.current.list

      const loadHistory = async () => {
        try {
          let page = await read({})
          const newestHeld = previous?.events[0]?.seq

          while (!cancelled && page.older !== undefined && newestHeld !== undefined
            && (page.events.at(-1)?.seq ?? 0) > newestHeld) {
            setLoadingMissed(true)
            const older = await read({ before: page.older })
            page = {
              events: [
                ...page.events,
                ...older.events,
              ],
              older: older.older,
            }
          }

          if (cancelled) {
            return
          }

          publish({
            list: withNewest({
              list: latest.current.task === task ? latest.current.list : undefined,
              read: page,
            }),
          })
        } catch (failure) {
          if (!cancelled) {
            setError((failure as Error).message)
          }
        } finally {
          if (!cancelled) {
            setLoading(false)
            setLoadingMissed(false)
          }
        }
      }

      setError(undefined)
      setLoading(true)
      const timer = setTimeout(
        loadHistory,
        previous ? LIVE_REFRESH_DEBOUNCE_MS : 0,
      )

      return () => {
        cancelled = true
        clearTimeout(timer)
      }
    },
    [
      task,
      through,
      connected,
      attempt,
    ],
  )

  return {
    list,
    loading: (loading && !list) || loadingMissed || loadingOlder,
    error: error ?? olderError,
    loadOlder,
    retry: () => {
      if (error === undefined && olderError !== undefined) {
        return loadOlder()
      }

      setError(undefined)
      setLoading(true)
      setAttempt(count => count + 1)
    },
  }
}
