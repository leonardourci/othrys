import { useMemo } from 'react'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { knownCards } from '#tasks/select.ts'
import { sessionViewKey, useSessionView } from '#web-app/session-view.ts'
import type { ObservedStatus } from './observed-status.ts'
import type { ProjectColumnData } from './project-view.ts'
import { ALL_DONE, doneOffBoard, filtersTasks, holdsOffBoard, leftBoard, matchesFilter, type TaskFilter } from './task-filter.ts'

const EVERYTHING: TaskFilter = {
  query: '',
  states: [],
}

export interface FilteredTasks {
  onBoard: Card[]
  offBoard: Card[]
  // Families that are in the list only because of a sub-task, which therefore has to show.
  foundInside: ReadonlySet<string>
}

export function useProjectFilter({
  titanId,
  column,
  state,
  open,
  statusOf,
}: {
  titanId: string
  column: ProjectColumnData
  state: TitanState
  open: string[]
  statusOf({ card }: { card: Card }): ObservedStatus
}) {
  const [
    filter,
    setFilter,
  ] = useSessionView({
    key: sessionViewKey({
      scope: 'project',
      id: `${titanId}:${column.id}`,
      field: 'filter',
    }),
    initial: EVERYTHING,
  })
  const active = filtersTasks(filter)
  const showsOffBoard = filter.states.includes(ALL_DONE)
  const old = useMemo(
    () => showsOffBoard ? doneOffBoard({
      state,
      column: column.id,
    }) : [],
    [
      showsOffBoard,
      state,
      column.id,
    ],
  )

  const filtered = (): FilteredTasks => {
    const matches = matchesFilter({
      filter,
      statusOf,
    })
    const parts = Map.groupBy(
      Object.values(knownCards({ state })),
      ({ parentId }) => parentId,
    )
    const foundInside = new Set<string>()

    const isShown = ({ card }: { card: Card }) => {
      if (matches({ card })) {
        return true
      }

      const children = parts.get(card.id) ?? []

      if (children.some(child => !child.hidden && matches({ card: child }))) {
        foundInside.add(card.id)

        return true
      }

      return [
        card,
        ...children,
      ].some(({ id }) => open.includes(id))
    }

    const onBoard = showsOffBoard ? column.cards.filter(card => !leftBoard({ card })) : column.cards

    return {
      onBoard: onBoard.filter(card => isShown({ card })),
      offBoard: old.filter(card => isShown({ card })),
      foundInside,
    }
  }

  const searchable = active || column.cards.length > 0 || holdsOffBoard({
    state,
    column: column.id,
  })
  const tasks: FilteredTasks = active ? filtered() : {
    onBoard: column.cards,
    offBoard: [],
    foundInside: new Set(),
  }

  return {
    filter,
    tasks,
    active,
    searchable,
    search: ({ query }: { query: string }) => setFilter({
      ...filter,
      query,
    }),
    choose: ({ states }: { states: string[] }) => setFilter({
      ...filter,
      states,
    }),
  }
}
