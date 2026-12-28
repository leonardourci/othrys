import type { TitanEvent, TitanState } from '#store/model.ts'
import { reportActor } from './actors.ts'
import { agentActivity } from '#workers/activity.ts'
import { taskDone } from '#tasks/select.ts'
import type { ContextNote } from './context-notes.ts'

export const isNotice = ({ note }: { note: Pick<ContextNote, 'wake'> }) =>
  note.wake?.kind === 'started' || note.wake?.kind === 'schedule'

export function noticeCurrent({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): boolean {
  if (note.wake?.kind !== 'started') {
    return true
  }

  const card = note.task ? state.cards[note.task] : undefined
  const activity = card && agentActivity({
    card,
    sessions: state.sessions,
    cards: state.cards,
  })
  const session = card && state.sessions?.[card.sessionIds?.[0] ?? '']
  const ended = (session?.sessionActivity ?? session?.activity ?? card?.sessionActivity ?? card?.activity) === 'ended'

  return !!card && !card.hidden && !taskDone({ card })
    && !ended && activity !== 'finished'
}

function startOvertaken({
  note,
  event,
}: {
  note: ContextNote
  event: TitanEvent
}): boolean {
  if (note.wake?.kind !== 'started') {
    return false
  }

  const workerLine = event.type === 'task.worker-line' && event.cardId === note.task
  const workerMessage = event.type === 'titan.message' && event.data.task === note.task
    && reportActor({ actor: event.actor })
  const sessionClosed = event.type === 'task.session' && event.cardId === note.task
    && !!event.data.before && !event.data.after

  return workerLine || workerMessage || sessionClosed
}

export const staleNotice = ({
  state,
  note,
  event,
}: {
  state: TitanState
  note: ContextNote
  event: TitanEvent
}) => isNotice({ note }) && (!noticeCurrent({
  state,
  note,
}) || startOvertaken({
  note,
  event,
}))

export const pendingNotices = ({ state }: { state: TitanState }) =>
  (state.contextNotes ?? []).filter(note => isNotice({ note }) && noticeCurrent({
    state,
    note,
  }))
