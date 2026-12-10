import type { ThreadPage } from '#titan/transcripts-read.ts'
import { log } from './log.ts'
import { connectionKind, pageHidden } from './page-timing.ts'

const GIVE_UP_MS = 5 * 60_000

interface Open {
  titanId: string
  kind: 'load' | 'switch'
  started: number
  hidden: boolean
}

const onScreen = ({ row }: { row: Element }) => {
  const scroller = row.closest('.chat-messages')

  if (!scroller || !row.checkVisibility({ visibilityProperty: true })) {
    return false
  }

  const shown = row.getBoundingClientRect()
  const frame = scroller.getBoundingClientRect()
  const height = Math.min(
    shown.bottom,
    frame.bottom,
    innerHeight,
  ) - Math.max(
    shown.top,
    frame.top,
    0,
  )
  const width = Math.min(
    shown.right,
    frame.right,
    innerWidth,
  ) - Math.max(
    shown.left,
    frame.left,
    0,
  )

  return height > 0 && width > 0
}

// How long an opened Titan chat took to paint its latest reply inside the viewport.
export function createChatOpenTimings({
  thread,
}: {
  thread({ titanId }: { titanId: string }): ThreadPage | null | undefined
}) {
  let current: Open | undefined
  let shownChat: string | undefined

  const watch = ({ open }: { open: Open }) => requestAnimationFrame(() => {
    if (current !== open || performance.now() - open.started > GIVE_UP_MS) {
      return
    }

    const chat = document.querySelector(`[data-titan-workspace="${CSS.escape(open.titanId)}"] .titan-chat .chat-messages`)

    // A chat left reading history shows its latest reply only when the owner scrolls there.
    if (chat?.hasAttribute('data-away')) {
      current = undefined

      return
    }

    const entries = thread({ titanId: open.titanId })?.conversation?.entries ?? []
    const messages = entries.filter(entry => entry.kind === 'message')
    const reply = messages.findLast(entry => entry.role === 'assistant')
    const row = reply && chat?.querySelector(`[data-entry-id="${CSS.escape(reply.id)}"]`)

    if (!row || !onScreen({ row })) {
      watch({ open })

      return
    }

    // The next frame starts after the one holding the reply was painted.
    requestAnimationFrame(() => {
      if (current !== open) {
        return
      }

      current = undefined
      log({
        operation: 'page.chat-open',
        titanId: open.titanId,
        ms: performance.now() - open.started,
        messages: messages.length,
        status: open.kind,
        connection: connectionKind(),
        visibility: open.hidden || pageHidden() ? 'hidden' : 'visible',
      })
    })
  })

  return {
    // `titanId` is absent when the page shows something other than a Titan's chat.
    navigated({
      titanId,
      kind,
      started,
    }: {
      titanId?: string
      kind: Open['kind']
      started: number
    }) {
      if (titanId === shownChat) {
        return
      }

      shownChat = titanId
      current = titanId ? {
        titanId,
        kind,
        started,
        hidden: pageHidden(),
      } : undefined

      if (current) {
        watch({ open: current })
      }
    },
    visibilityChanged() {
      if (current && pageHidden()) {
        current.hidden = true
      }
    },
    stop() {
      current = undefined
      shownChat = undefined
    },
  }
}
