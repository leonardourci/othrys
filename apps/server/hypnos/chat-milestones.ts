import type { TitanMessage } from '#titan/model.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import { messageEntry } from '#chat/chat-messages.ts'
import { threadEntryOrder } from '#chat/thread-order.ts'
import { nightMilestone } from './milestone-id.ts'

export function nightMilestoneMessages({
  messages,
  titanId,
}: {
  messages: TitanMessage[]
  titanId: string
}) {
  return messages.filter(message => {
    const milestone = nightMilestone({ id: message.id })

    return message.kind === 'divider' && message.actor === 'othrys' && !message.task
      && milestone?.titanId === titanId
  })
}

export function withNightMilestones({
  entries,
  messages,
  titanId,
  from,
  to,
  oldest,
  latest,
}: {
  entries: ThreadEntry[]
  messages: TitanMessage[]
  titanId: string
  from?: string
  to?: string
  oldest: boolean
  latest: boolean
}) {
  const milestones = nightMilestoneMessages({
    messages,
    titanId,
  })
  const ids = new Set(milestones.map(message => message.id))
  const ordinary = entries.filter(entry => !ids.has(entry.id))
  const page = milestones.filter(message => (oldest || from !== undefined && message.at >= from)
    && (latest || to !== undefined && message.at < to))

  return [
    ...ordinary,
    ...page.map(message => messageEntry({
      message,
      boundaries: true,
    })),
  ]
    .sort((
      first,
      second,
    ) => threadEntryOrder({
      first,
      second,
    }))
}
