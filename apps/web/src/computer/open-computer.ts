import { createContext } from 'react'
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

// Opens a task's card, also one of another Titan.
export const OpenAnyTask = createContext<({
  titanId,
  id,
}: {
  titanId: string
  id: string
}) => void>(() => {})
