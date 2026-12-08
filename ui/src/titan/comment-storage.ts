import { draftComment } from '#titan/drafts/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { log } from '#web-app/log.ts'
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
    if (record === null || (record !== key && !record.startsWith(prefix))) {
      continue
    }

    const raw = localStorage.getItem(record)
    let value: unknown

    try {
      value = JSON.parse(raw ?? 'null')
    } catch (error) {
      log({
        level: 'error',
        operation: 'page.draft-migrate',
        error,
      })
      continue
    }

    const items = record === key && value && typeof value === 'object'
      ? (value as Record<string, unknown>)[TITAN_CARD] : [value]

    keys.push(record)

    if (!Array.isArray(items)) {
      continue
    }

    for (const item of items) {
      const comment = draftComment({ value: item })

      if (comment) {
        comments.push(comment)
      }
    }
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
