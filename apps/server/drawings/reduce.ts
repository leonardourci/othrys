import type { TitanEvent, TitanState } from '#store/model.ts'
import { touch } from '#tasks/touch.ts'
import { ownerActor } from '#titan/actors.ts'

function cardTheOwnerWroteOn({ event }: { event: TitanEvent }): string | undefined {
  if (!ownerActor({ actor: event.actor })) {
    return undefined
  }

  if (event.type === 'titan.message') {
    return event.data.toOwner ? undefined : event.data.task
  }

  return event.type === 'card.replied' && event.data.worker ? event.cardId : undefined
}

export function seeAnsweredDrawings({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): void {
  const task = cardTheOwnerWroteOn({ event })

  for (const drawing of (task && state.cards[task]?.drawings) || []) {
    drawing.seen = drawing.versions.at(-1)?.number
  }
}

export function applyDrawing({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type === 'task.drawings-pruned') {
    for (const drawing of state.cards[event.cardId]?.drawings ?? []) {
      drawing.versions = drawing.versions.slice(-1)
    }

    return true
  }

  if (event.type === 'task.drawing-seen') {
    const seen = state.cards[event.cardId]?.drawings?.find(({ name }) => name === event.data.name)

    if (seen) {
      seen.seen = event.data.number
    }

    return true
  }

  if (event.type !== 'task.drawing') {
    return false
  }

  const card = state.cards[event.cardId]

  if (!card) {
    return true
  }

  const {
    name,
    title,
    description,
    version,
  } = event.data
  const drawings = card.drawings ?? []
  const known = drawings.find(drawing => drawing.name === name)
  const drawing = {
    ...known,
    name,
    title,
    description,
    versions: [
      ...known?.versions ?? [],
      {
        ...version,
        at: event.at,
        by: event.actor,
      },
    ],
  }
  card.drawings = known
    ? drawings.map(other => other === known ? drawing : other)
    : [
      ...drawings,
      drawing,
    ]
  touch({
    card,
    event,
  })

  return true
}
