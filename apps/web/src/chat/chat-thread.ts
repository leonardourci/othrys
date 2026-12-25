import type { ThreadPage } from '#titan/transcripts-read.ts'
import type { Command } from '#web-connection/connection.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatComment } from './chat.ts'
import type { ChatScroll } from './chat-scroll.ts'
import type { OlderRows } from './chat-view.tsx'
import { loadEarlierMessages, threadArgs } from './conversation-history.ts'
import { oldestKeptEntry, ROWS_BEFORE_LETTING_GO } from './old-messages.ts'

const interruptedRead = ({ error }: { error: unknown }) =>
  error instanceof CommandFailure && (error.code === 'THREAD_SUPERSEDED' || error.code === 'DISCONNECTED')

export function useChatThread({
  card,
  session,
  page,
  command,
  connected,
  scroll,
}: {
  card: string
  session?: string
  page: ThreadPage | null | undefined
  command: Command
  connected: boolean
  scroll: ChatScroll
}) {
  const [
    opened,
    setOpened,
  ] = useState(false)
  const [
    error,
    setError,
  ] = useState('')
  const [
    loadingEarlier,
    setLoadingEarlier,
  ] = useState(false)
  const loaded = useRef(page)
  useLayoutEffect(() => {
    loaded.current = page
  })
  const rangeRead = useRef<Promise<void>>(Promise.resolve())

  useEffect(
    () => {
      setOpened(false)

      if (!connected) {
        return
      }

      let cancelled = false

      const open = async () => {
        try {
          await command({
            name: 'thread',
            args: threadArgs({
              card,
              page: loaded.current,
            }),
          })

          if (!cancelled) {
            setError('')
          }
        } catch (failure) {
          if (!cancelled && !interruptedRead({ error: failure })) {
            setError(failure instanceof Error ? failure.message : String(failure))
          }
        } finally {
          if (!cancelled) {
            setOpened(true)
          }
        }
      }

      rangeRead.current = open()

      return () => {
        cancelled = true
      }
    },
    [
      card,
      session,
      connected,
      command,
    ],
  )

  const rows = page?.entries.length ?? 0
  const fewestRows = useRef(Infinity)
  const lettingGo = useRef(false)

  useEffect(
    () => {
      if (!connected || !opened || loadingEarlier || lettingGo.current || !scroll.atRest()) {
        return
      }

      fewestRows.current = Math.min(
        fewestRows.current,
        rows,
      )
      const grown = rows - fewestRows.current >= ROWS_BEFORE_LETTING_GO
      const oldest = grown && page && scroll.scroller.current ? oldestKeptEntry({
        page,
        scroller: scroll.scroller.current,
      }) : undefined

      if (!oldest) {
        return
      }

      const letOldMessagesGo = async () => {
        lettingGo.current = true

        try {
          const result = await command({
            name: 'thread',
            args: threadArgs({
              card,
              page,
              oldest,
            }),
          })
          const thread = result.thread as ThreadPage | undefined

          if (thread) {
            loaded.current = thread
            fewestRows.current = thread.entries.length
          }
        } catch { /* The rows stay, and the next new one tries again. */ } finally {
          lettingGo.current = false
        }
      }

      rangeRead.current = letOldMessagesGo()
    },
    [
      card,
      command,
      connected,
      opened,
      loadingEarlier,
      rows,
      scroll.reading,
    ],
  )

  const read = async ({ before }: { before: string }) => {
    const result = await command({
      name: 'thread',
      args: [
        card,
        before,
      ],
    })

    return result.thread as ThreadPage
  }

  const older: OlderRows | undefined = connected && opened ? {
    cursor: page?.older,
    load: async ({ cursor }) => {
      try {
        await read({ before: cursor })
      } catch (error) {
        if (!interruptedRead({ error })) {
          throw error
        }
      }
    },
  } : undefined

  const loadEarlier = async ({
    until,
    message,
  }: {
    until?: string
    message?: string
  }) => {
    setLoadingEarlier(true)

    try {
      await rangeRead.current
      await loadEarlierMessages({
        page: loaded.current,
        until,
        message,
        load: read,
      })
    } catch (error) {
      if (!interruptedRead({ error })) {
        throw error
      }
    } finally {
      setLoadingEarlier(false)
    }
  }

  const loadComment = async ({ comment }: { comment: ChatComment }) => {
    scroll.stopFollowing()
    const selector = `[data-comment-id="${CSS.escape(comment.id)}"] .composer-text`

    if (scroll.content.current?.querySelector(selector)) {
      return
    }

    await loadEarlier({
      until: comment.at,
      message: comment.messageId,
    })
  }

  return {
    older,
    error,
    loadingEarlier,
    loadEarlier,
    loadComment,
  }
}
