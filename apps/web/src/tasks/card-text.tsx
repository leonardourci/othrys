import type { Card } from '#tasks/model.ts'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { OwnTask } from './task-reference.tsx'

export function CardText({
  card,
  text,
}: {
  card: Card
  text: string
}) {
  return <OwnTask.Provider value={card.id}><RichText text={text} /></OwnTask.Provider>
}
