import type { Drawing } from '#drawings/model.ts'
import { sessionView, useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from '#web-tasks/task-view.ts'

interface OpenDrawing {
  // Left out, the task's newest drawing shows. The page may not have the card's drawings yet when it asks for it.
  name?: string
  // Left out, the newest version shows, also one that arrives while the drawing is open.
  version?: number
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

const lastShown = ({ drawing }: { drawing: Drawing }) => drawing.versions.at(-1)?.at ?? ''

export function drawingShown({
  open,
  drawings = [],
}: {
  open: OpenDrawing | null
  drawings?: Drawing[]
}): Drawing | undefined {
  if (!open) {
    return undefined
  }

  return open.name === undefined ? drawings.toSorted((
    a,
    b,
  ) => lastShown({ drawing: a }).localeCompare(lastShown({ drawing: b }))).at(-1)
    : drawings.find(({ name }) => name === open.name)
}

export const openNewestDrawing = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => sessionView<OpenDrawing | null>({
  key: drawingKey({
    titanId,
    task,
  }),
  initial: null,
}).set({})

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
