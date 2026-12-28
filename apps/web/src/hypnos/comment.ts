import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { ChatDrafts } from '#web-chat/chat-drafts.ts'
import { quoteInto } from '#web-chat/chat.ts'

interface NightQuote {
  titanId: string
  task: string
  text: string
}
let quote: NightQuote | null = null
const changes = new EventTarget()

export function quoteNightItem({
  titanId,
  task,
  text,
}: NightQuote) {
  quote = {
    titanId,
    task,
    text,
  }
  changes.dispatchEvent(new Event('change'))
}

export function useNightQuote({
  titanId,
  task,
  drafts,
}: {
  titanId: string
  task: string
  drafts: ChatDrafts
}) {
  const subscribe = useCallback<Parameters<typeof useSyncExternalStore>[0]>(
    update => {
      changes.addEventListener(
        'change',
        update,
      )

      return () => changes.removeEventListener(
        'change',
        update,
      )
    },
    [],
  )
  const pending = useSyncExternalStore(
    subscribe,
    () => quote,
  )
  useEffect(
    () => {
      if (!pending || quote !== pending || pending.task !== task || pending.titanId !== titanId) {
        return
      }

      drafts.setDraft({
        text: quoteInto({
          draft: drafts.read().text,
          text: pending.text,
        }),
      })
      drafts.flush()
      quote = null
      changes.dispatchEvent(new Event('change'))
    },
    [
      pending,
      titanId,
      task,
      drafts,
    ],
  )
}

export const nightCommentText = ({
  nightId,
  item,
  text,
}: {
  nightId: string
  item?: string
  text: string
}) => `Hypnos night ${nightId}${item ? ` · item ${item}` : ''}\n${text}`
