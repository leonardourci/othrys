import { keysWhere } from '#store/draft.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Card } from './model.ts'
import { touch } from './touch.ts'
import { taskDone } from './select.ts'
import { cloneValue } from '#store/json-copy.ts'

// Logs from before schedules set and rang bells on cards; reading them gives the same cards as ever.
function clearReminder({ card }: { card: Card }) {
  delete card.reminder
}

export function stopReminders({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}) {
  const repeating = keysWhere({
    record: state.cards,
    matches: ({ value }) => Boolean(value.reminder?.repeat),
  })

  for (const id of repeating) {
    const card = state.cards[id]!
    const repeat = card.reminder!.repeat!
    const workerStarted = (event.type === 'task.launched' && event.cardId === card.id)
      || (event.type === 'task.session' && event.data.after === card.id && (event.data.working || event.data.handoff))

    const done = repeat.until === 'task-done' && taskDone({ card })
    const stopped = done || (repeat.until === 'worker-started' && workerStarted)

    if (stopped) {
      clearReminder({ card })
      touch({
        card,
        event,
      })
    }
  }
}

export function applyReminder({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type !== 'task.reminder' && event.type !== 'task.reminder-due') {
    return false
  }

  const card = state.cards[event.cardId]

  if (!card) {
    return true
  }

  if (event.type === 'task.reminder') {
    if (event.data.after === null) {
      clearReminder({ card })
    } else {
      clearReminder({ card })
      card.reminder = {
        id: event.id,
        at: event.data.after,
      }

      if (event.data.repeat) {
        card.reminder.repeat = cloneValue({ value: event.data.repeat })
      }
    }
  } else {
    const finished = card.reminder?.dueAt && !card.reminder.repeat

    if (card.reminder?.id !== event.data.reminder || finished) {
      return true
    }

    const reminder = card.reminder
    reminder.dueAt = event.at
    reminder.dueEvent = event.id

    if (event.data.nextAt) {
      reminder.at = event.data.nextAt
    } else if (event.data.nextAt === null) {
      delete reminder.repeat
    }

    card.hidden = false
    delete card.expired

    if (!event.data.grouped) {
      state.titanMessages = [
        ...(state.titanMessages ?? []),
        {
          ...event.data.message,
          id: event.id,
          at: event.at,
          actor: event.actor,
        },
      ]
    }
  }

  touch({
    card,
    event,
  })

  return true
}
