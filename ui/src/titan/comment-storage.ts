import { draftComment } from '#titan/drafts/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { ChatComment } from './chat.ts'

export function legacyComments({ key }: { key: string }) {
  const comments: ChatComment[] = []
  const keys: string[] = []
  const prefix = `${key}:${encodeURIComponent(TITAN_CARD)}:`

  for (const record of Array.from(
    { length: localStorage.length },
    (
      _,
      index,
    ) => localStorage.key(index),
  )) {
    if (record !== key && !record?.startsWith(prefix)) {
      continue
    }

    if (!record) {
      continue
    }

    keys.push(record)

    try {
      const value: unknown = JSON.parse(localStorage.getItem(record) ?? 'null')
      const items = record === key && value && typeof value === 'object' ? (value as Record<string, unknown>)[TITAN_CARD] : [value]

      if (Array.isArray(items)) {
        for (const item of items) {
          const comment = draftComment({ value: item })

          if (comment) {
            comments.push(comment)
          }
        }
      }
    } catch { /* An unreadable legacy record has no recoverable comment. */ }
  }

  return {
    comments: [
      ...new Map(comments.map(comment => [
        comment.id,
        comment,
      ])).values(),
    ],
    clear: () => {
      for (const record of keys) {
        localStorage.removeItem(record)
      }
    },
  }
}
