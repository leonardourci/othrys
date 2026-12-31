import { createContext } from 'react'
import type { TaskAction } from '#computer/task-actions.ts'
import { sessionView, useSessionView } from '#web-app/session-view.ts'
import { taskViewKey } from '#web-tasks/task-view.ts'

interface Place {
  titanId: string
  task: string
}

const viewKey = ({
  titanId,
  task,
}: Place) => taskViewKey({
  titanId,
  id: task,
  field: 'computer',
})

export const openComputer = ({ ...place }: Place) => sessionView({
  key: viewKey(place),
  initial: false,
}).set(true)

export const useOpenComputer = ({ ...place }: Place) => useSessionView({
  key: viewKey(place),
  initial: false,
})

interface AnyTask {
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
  actOnComputer({
    titanId,
    task,
    action,
  }: Place & { action: TaskAction }): void
}

// KEEP: A task may wait for one of another Titan, so what is done from its view goes to any task.
export const AnyTaskContext = createContext<AnyTask>({
  openCard: () => {},
  actOnComputer: () => {},
})
