import { fullModelName } from '#accounts/model-catalog.ts'
import type { Output } from '#cli/cli-support.ts'
import { markedKinds } from '#messages/about.ts'
import { clip } from '#oracle/text.ts'
import { activityEntries, matchingEntries, type ActivityEntry } from './activity.ts'
import { taskUpdates } from './updates-page.ts'
import type { TaskEvent } from './updates.ts'

const ENOUGH_ENTRIES = 20
const TEXT_CHARS = 1000

const entryRow = ({
  entry: {
    at,
    seq,
    kind,
    title,
    text,
    comments,
    link,
  },
}: {
  entry: ActivityEntry
}): Output => ({
  at,
  seq,
  kind,
  title,
  text: clip({
    text: [
      ...comments.map(({
        words,
        about,
      }) => `“${words}” ${about}.`),
      text,
    ].join(' '),
    size: TEXT_CHARS,
  }),
  ...(link ? { link: link.url } : {}),
})

export function taskActivity({
  titanId,
  ref,
  about,
  before,
}: {
  titanId: string
  ref: string
  about?: string
  before?: number
}): Output {
  const kinds = markedKinds({ about })
  const entries: ActivityEntry[] = []
  let page = taskUpdates({
    titanId,
    ref,
    before,
  })

  const take = () => entries.push(...matchingEntries({
    entries: activityEntries({
      cardId: page.task,
      events: page.events as TaskEvent[],
      oldestFirst: false,
      nameModel: fullModelName,
    }),
    query: '',
    kinds,
  }))
  take()

  while (entries.length < ENOUGH_ENTRIES && page.older !== undefined) {
    page = taskUpdates({
      titanId,
      ref,
      before: page.older,
    })
    take()
  }

  return {
    task: page.task,
    entries: entries.length ? entries.map(entry => entryRow({ entry })) : 'none: nothing of this kind on the card',
    ...(page.older === undefined ? {} : { next: page.older }),
  }
}
