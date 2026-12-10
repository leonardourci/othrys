import { readEvents } from '#core/event-log.ts'
import type { TitanEvent } from '#core/model.ts'
import { loadTitan } from '#core/store.ts'
import { TitanError } from '#store/errors.ts'
import { capItem } from '#store/size-cap.ts'
import { findCard } from './push-rules.ts'
import { UPDATES_MAX_PAGE, UPDATES_PAGE, updateTasks, type UpdatesPage } from './updates.ts'

const READ_BATCH = 200

export function taskUpdates({
  titanId,
  ref,
  before,
  limit = UPDATES_PAGE,
}: {
  titanId: string
  ref: string
  before?: number
  limit?: number
}): UpdatesPage {
  if (!Number.isInteger(limit) || limit < 1 || limit > UPDATES_MAX_PAGE) {
    throw new TitanError({
      message: `limit must be 1–${UPDATES_MAX_PAGE}`,
      code: 'VALIDATION_ERROR',
    })
  }

  if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
    throw new TitanError({
      message: 'before must be an event seq',
      code: 'VALIDATION_ERROR',
    })
  }

  const task = findCard({
    state: loadTitan({ titanId }).state,
    ref,
  })
  const read = readUpdateEvents({
    titanId,
    cardId: task.id,
    before,
    limit: limit + 1,
  })
  const page = read.slice(
    0,
    limit,
  )

  const events = page.map(event => capItem({ value: event }))

  if (read.length > limit) {
    return {
      task: task.id,
      events,
      older: page.at(-1)!.seq,
    }
  }

  return {
    task: task.id,
    events,
  }
}

export function readUpdateEvents({
  titanId,
  cardId,
  before,
  limit,
  types,
}: {
  types?: string[]
  titanId: string
  cardId?: string
  before?: number
  limit: number
}): TitanEvent[] {
  const shown = ({ event }: { event: TitanEvent }) => {
    const tasks = updateTasks({ event })

    return cardId === undefined ? tasks.length > 0 : tasks.includes(cardId)
  }

  // Not every event is an Updates row, so the read goes back one batch at a time until the page is full.
  const batch = Math.max(
    limit,
    READ_BATCH,
  )
  const found: TitanEvent[] = []
  let cursor = before
  let more = true

  while (more && found.length < limit) {
    const read = readEvents({
      titanId,
      cardId,
      types,
      before: cursor,
      descending: true,
      limit: batch,
    })
    found.push(...read.filter(event => shown({ event })))
    more = read.length === batch
    cursor = read.at(-1)?.seq
  }

  return found.slice(
    0,
    limit,
  )
}
