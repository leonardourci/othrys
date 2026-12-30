import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Drawing } from '#drawings/model.ts'
import { modelName } from '#agents/model-name.ts'
import { activityEntries } from '#tasks/activity.ts'
import { doneCheckText } from '#tasks/delivery/done-check-text.ts'
import type { TaskEvent } from '#tasks/updates.ts'
import { reportActor } from './actors.ts'
import type { ContextNote } from './context-notes.ts'

interface Hearing {
  wakes: boolean
  staysOpenUntilProcessed: boolean
}

const WAKES_UNTIL_PROCESSED: Hearing = {
  wakes: true,
  staysOpenUntilProcessed: true,
}
const WAKES_ONCE: Hearing = {
  wakes: true,
  staysOpenUntilProcessed: false,
}
const WITH_THE_NEXT_TURN: Hearing = {
  wakes: false,
  staysOpenUntilProcessed: false,
}

const CARD_NEWS = {
  done: WAKES_UNTIL_PROCESSED,
  blocked: WAKES_UNTIL_PROCESSED,
  reply: WAKES_UNTIL_PROCESSED,
  'needs-you': WAKES_ONCE,
  drawing: WAKES_ONCE,
  decision: WITH_THE_NEXT_TURN,
  learning: WITH_THE_NEXT_TURN,
  next: WITH_THE_NEXT_TURN,
}

type NewsKind = keyof typeof CARD_NEWS

interface News {
  id: string
  kind: NewsKind
  text: string
  topic?: string
}

type CardNews = News & Hearing

const newsKind = ({ kind }: { kind: string }): NewsKind | undefined => Object.hasOwn(
  CARD_NEWS,
  kind,
) ? kind as NewsKind : undefined

const drawingTopic = ({ name }: Pick<Drawing, 'name'>) => `drawing:${name}`

function newsOf({ event }: { event: TitanEvent }): News[] {
  if (event.type === 'task.done-checked') {
    return [
      {
        id: event.id,
        kind: 'done',
        text: `done: ${event.data.text}. Git: ${doneCheckText({ check: event.data })}`,
      },
    ]
  }

  if (!reportActor({ actor: event.actor })) {
    return []
  }

  if (event.type === 'task.drawing') {
    const {
      name,
      title,
      version,
    } = event.data

    return [
      {
        id: event.id,
        kind: 'drawing',
        topic: drawingTopic({ name }),
        text: `drawing: ${title}, version ${version.number}, is ready for the owner`,
      },
    ]
  }

  if (event.type !== 'task.worker-line') {
    return []
  }

  const {
    code,
    text,
    checkCopy,
  } = event.data
  const recorded = activityEntries({
    cardId: event.cardId,
    events: [event as TaskEvent],
    oldestFirst: true,
    nameModel: modelName,
  }).flatMap((entry): News[] => {
    const kind = entry.mark && newsKind({ kind: entry.kind })

    return kind ? [
      {
        id: entry.id,
        kind,
        text: `${entry.mark}: ${entry.text}`,
      },
    ] : []
  })
  const kind = newsKind({ kind: code })
  const toldAfterCopyCheck = !!checkCopy

  return kind && !toldAfterCopyCheck ? [
    {
      id: event.id,
      kind,
      text: `${code}: ${text}`,
    },
    ...recorded,
  ] : recorded
}

export function cardNews({ event }: { event: TitanEvent }): CardNews[] {
  return newsOf({ event }).map(news => ({
    ...news,
    ...CARD_NEWS[news.kind],
  }))
}

export function newsIsOver({
  state,
  note,
}: {
  state: TitanState
  note: ContextNote
}): boolean {
  if (!note.heardOnce) {
    return false
  }

  const card = state.cards[note.task ?? '']

  if (!card) {
    return true
  }

  const drawing = card.drawings?.find(({ name }) => drawingTopic({ name }) === note.topic)

  return drawing ? drawing.seen === drawing.versions.at(-1)?.number : !card.needsYou
}
