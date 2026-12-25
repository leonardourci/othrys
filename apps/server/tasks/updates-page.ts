import { readEvents } from '#store/event-log.ts'
import type { TitanEvent } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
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
  const state = loadTitan({ titanId }).state
  const migrated = new Map((state.titanMessages ?? []).filter(message =>
    /^legacy-(?:owner|permission|reply):/.test(message.id)).map(message => [
    message.id,
    message,
  ]))

  const shown = ({ event }: { event: TitanEvent }) => {
    const tasks = updateTasks({ event })

    return cardId === undefined ? tasks.length > 0 : tasks.includes(cardId)
  }

  const batch = Math.max(
    limit,
    READ_BATCH,
  )
  const found: TitanEvent[] = []
  let cursor = before
  let moreEvents = true

  while (moreEvents && found.length < limit) {
    const read = readEvents({
      titanId,
      cardId,
      types,
      before: cursor,
      descending: true,
      limit: batch,
    })
    const projected = read.map(event => {
      const questionId = event.type === 'task.asked' ? event.data.id
        : event.type.startsWith('task.ask.') ? (event.data as { ask?: string }).ask : undefined
      const legacyId = questionId ? `legacy-owner:${event.cardId}:${questionId}`
        : event.type === 'task.permission' && typeof event.data.id === 'string'
          ? `legacy-permission:${event.cardId}:${event.data.id}`
          : event.type === 'task.steering.queued' ? `legacy-reply:${event.cardId}:${event.data.message.id}` : undefined
      const message = legacyId ? migrated.get(legacyId) : undefined

      if (!message || message.at !== event.at) {
        return event
      }

      return {
        ...event,
        actor: message.actor,
        type: 'titan.message' as const,
        data: message,
      }
    })
    found.push(...projected.filter(event => shown({ event })))
    moreEvents = read.length === batch
    cursor = read.at(-1)?.seq
  }

  return found.slice(
    0,
    limit,
  )
}
