import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import type { Drawing } from '#drawings/model.ts'
import type { Card } from '#tasks/model.ts'
import { sessionView, useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from '#web-tasks/task-view.ts'
import type { ShownPlace } from './drawing-page.tsx'

interface OpenDrawing {
  // KEEP: Left out, the drawing opens only while it is news. The page may not have the card yet when it asks.
  name?: string
  // KEEP: Left out, the newest version shows, also one that arrives while the drawing is open.
  version?: number
  place?: ShownPlace
}

const drawingKey = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => taskViewKey({
  titanId,
  id: task,
  field: 'drawing',
})

const newestVersion = ({ drawing }: { drawing: Drawing }) => drawing.versions.at(-1)

function drawingInTheNews({ card }: { card: Card }): Drawing | undefined {
  const newest = card.drawings?.toSorted((
    a,
    b,
  ) => (newestVersion({ drawing: a })?.at ?? '').localeCompare(newestVersion({ drawing: b })?.at ?? '')).at(-1)
  const unseen = newest && (newestVersion({ drawing: newest })?.number ?? 0) > (newest.seen ?? 0)

  return card.needsYou || unseen ? newest : undefined
}

export function drawingShown({
  open,
  card,
}: {
  open: OpenDrawing | null
  card: Card
}): Drawing | undefined {
  if (!open) {
    return undefined
  }

  return open.name === undefined ? drawingInTheNews({ card })
    : card.drawings?.find(({ name }) => name === open.name)
}

export const openDrawing = ({
  titanId,
  task,
  name,
}: {
  titanId: string
  task: string
  name?: string
}) => sessionView<OpenDrawing | null>({
  key: drawingKey({
    titanId,
    task,
  }),
  initial: null,
// eslint-disable-next-line othrys/object-params -- React owns functional state updaters.
}).set(current => disclosureValue({
  current,
  opened: { name },
  closed: null,
  same: ({
    current,
    opened,
  }) => current !== null && current.name === opened?.name,
}))

export const useOpenDrawing = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => useSessionView<OpenDrawing | null>({
  key: drawingKey({
    titanId,
    task,
  }),
  initial: null,
})
