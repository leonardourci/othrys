import { draftComment } from '#titan/drafts/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { log } from '#web-app/log.ts'
import { sendableComment, type ChatComment } from './chat.ts'

export function legacyComments({ key }: { key: string }) {
  const comments = new Map<string, ChatComment>()
  const keys: string[] = []
  const prefix = `${key}:${encodeURIComponent(TITAN_CARD)}:`

  const records = Array.from(
    { length: localStorage.length },
    (
      _,
      index,
    ) => localStorage.key(index),
  ).filter(record => record?.startsWith(prefix))

  for (const record of [
    key,
    ...records,
  ]) {
    if (record === null) {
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

    const aggregate = record === key
    const items = aggregate && value && typeof value === 'object'
      ? (value as Record<string, unknown>)[TITAN_CARD] : [value]

    keys.push(record)

    if (!Array.isArray(items)) {
      continue
    }

    for (const item of items) {
      const comment = draftComment({ value: item })

      if (!comment || !sendableComment({ comment })) {
        continue
      }

      if (aggregate || record === `${prefix}${encodeURIComponent(comment.id)}`) {
        comments.set(
          comment.id,
          comment,
        )
      }
    }
  }

  return {
    comments: [...comments.values()],
    clear: () => {
      for (const record of keys) {
        localStorage.removeItem(record)
      }
    },
  }
}
