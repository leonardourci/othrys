import { TITAN_CARD } from '#titan/identity.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import type { ChatEntry } from './messages.tsx'

export type QueueChange = { text: string } | { before: string } | 'last' | 'now' | 'remove'

export function queueCommand({
  card,
  id,
  change,
}: {
  card: string
  id: string
  change: QueueChange
}) {
  const flags = {
    last: ['--last'],
    now: ['--now'],
    remove: ['--remove'],
  }
  let options: string[]

  if (typeof change === 'string') {
    options = flags[change]
  } else if ('text' in change) {
    options = [`--text=${change.text}`]
  } else {
    options = [
      '--before',
      change.before,
    ]
  }

  if (card !== TITAN_CARD) {
    return {
      name: 'task',
      args: [
        'queued',
        card,
        id,
        ...options,
      ],
    }
  }

  const args = change === 'remove' ? [
    'cancel',
    id,
  ] : [
    'queue',
    id,
    ...options,
  ]

  return {
    name: 'titan',
    args,
  }
}

export function removableMessage({ entry }: { entry: ChatEntry }) {
  return entry.unsent !== undefined && !entry.checking && !entry.sending && !entry.received
}

export async function removeMessage({
  drafts,
  text,
  remove,
}: {
  drafts: ChatDrafts
  text: string
  remove(): Promise<boolean>
}) {
  const removed = await remove()

  if (removed) {
    if (!drafts.read().text.trim()) {
      drafts.setDraft({ text: text.slice(0, 0) })
    }

    drafts.flush()
  }

  return removed
}
