import type { TitanEvent, TitanState } from '#core/model.ts'
import { touch } from '#tasks/touch.ts'
import { projectFolderName } from '#projects/folder-name.ts'

export function applyPause({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type !== 'scope.pause' && event.type !== 'task.pause-resumed' && event.type !== 'task.pause-interrupted') {
    return false
  }

  if (event.type === 'task.pause-interrupted') {
    const card = state.cards[event.cardId]

    if (card && !card.interruptedWork) {
      card.interruptedWork = {
        id: event.data.pause,
        jobs: [...event.data.jobs],
      }
      touch({
        card,
        event,
      })
    }

    return true
  }

  if (event.type === 'task.pause-resumed') {
    const card = state.cards[event.cardId]

    if (card?.interruptedWork?.id === event.data.pause) {
      delete card.interruptedWork
      touch({
        card,
        event,
      })
    }

    return true
  }

  const {
    scope,
    pause,
  } = event.data
  const project = 'project' in scope ? projectFolderName({ name: scope.project }) : undefined
  const key = project ? `project:${project}` : 'titan'

  if (!('task' in scope)) {
    state.pauseChanges = {
      ...state.pauseChanges,
      [key]: event.id,
    }
  }

  if ('titan' in scope) {
    if (pause) {
      state.pause = structuredClone(pause)
    } else {
      delete state.pause
    }
  } else if ('project' in scope) {
    state.projectPauses = { ...state.projectPauses }

    if (pause) {
      state.projectPauses = {
        ...state.projectPauses,
        [project!]: structuredClone(pause),
      }
    } else {
      delete state.projectPauses[project!]
    }
  } else {
    const card = state.cards[scope.task]

    if (card) {
      if (pause) {
        card.pause = structuredClone(pause)
        card.workerAlarmReset = event.id

        if (card.workerAlarm?.kind === 'stopped') {
          delete card.workerAlarm
        }
      } else {
        delete card.pause
      }

      touch({
        card,
        event,
      })
    }
  }

  for (const stopped of event.data.stopped ?? []) {
    const card = state.cards[stopped.task]

    if (card && !card.interruptedWork) {
      card.interruptedWork = {
        id: event.id,
        jobs: [...stopped.jobs],
      }
      touch({
        card,
        event,
      })
    }
  }

  return true
}
