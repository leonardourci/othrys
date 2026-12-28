import { useEffect, useSyncExternalStore } from 'react'
import { TITAN_CARD } from '#titan/identity.ts'
import type { ChatDrafts } from '#web-chat/chat-drafts.ts'
import { quoteInto } from '#web-chat/chat.ts'

interface NightQuote {
  titanId: string
  task: string
  text: string
}
let quote: NightQuote | null = null
const changes = new EventTarget()

// eslint-disable-next-line othrys/object-params -- React owns subscription callbacks.
const subscribe = (listener: () => void) => {
  changes.addEventListener(
    'change',
    listener,
  )

  return () => changes.removeEventListener(
    'change',
    listener,
  )
}

export function quoteNightItem({ ...next }: NightQuote) {
  quote = next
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
  const pending = useSyncExternalStore(
    subscribe,
    () => quote,
  )
  useEffect(
    () => {
      if (!pending || pending.task !== task || pending.titanId !== titanId) {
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

export { TITAN_CARD }
