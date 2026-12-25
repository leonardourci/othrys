import type { TitanEvent, TitanState } from '#core/model.ts'
import { touch } from '#tasks/touch.ts'

export function applyDrawing({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type !== 'task.drawing') {
    return false
  }

  const card = state.cards[event.cardId]

  if (card) {
    const {
      name,
      title,
      version,
    } = event.data
    const drawings = card.drawings ?? []
    const known = drawings.find(drawing => drawing.name === name)
    const drawing = {
      name,
      title,
      versions: [
        ...known?.versions ?? [],
        {
          ...version,
          at: event.at,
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
  }

  return true
}
