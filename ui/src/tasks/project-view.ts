import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import type { CurrentAction } from '#titan/calls.ts'
import { knownCards } from '#tasks/select.ts'
import { projectGroup } from '#projects/groups.ts'
import { compareTasks, taskProjectGroup } from '#tasks/order.ts'
import { projectTitle } from '#web-projects/view.ts'
import { observedStatus, type ObservedStatus } from './observed-status.ts'

export const IDEAS_COLUMN = 'ideas'
export interface ProjectColumnData {
  id: string
  title: string
  repositories: string[]
  cards: Card[]
  needsYou?: number
  running?: number
}

// Cards sort only among siblings that share this scope; an Ideas root card's scope also marks the rows it can move to.
export const taskSortScope = ({
  titanId,
  column,
  parent,
}: {
  titanId: string
  column: string
  parent?: string
}) => `${titanId}:${column}:${parent ?? 'root'}`

// The one attached project an Ideas card dropped on this row moves to; a row grouping several has no single answer.
export function ideasDestination({
  state,
  column,
}: {
  state: TitanState
  column: string
}) {
  if (column === IDEAS_COLUMN) {
    return undefined
  }

  const attached = (state.projects ?? []).filter(project => !project.detached
    && projectGroup({ project }).id === column)

  return attached.length === 1 ? attached[0]!.name : undefined
}

interface Rollup {
  status: ObservedStatus
  children: Card[]
  done: number
}
const rollups = new WeakMap<TitanState, {
  actions: Record<string, CurrentAction>
  children: Map<string, Card[]>
  tasks: Map<string, Rollup>
}>()

export function taskRollup({
  state,
  card,
  actions,
}: {
  state: TitanState
  card: Card
  actions: Record<string, CurrentAction>
}) {
  let cached = rollups.get(state)

  if (!cached || cached.actions !== actions) {
    const children = new Map<string, Card[]>()

    const cards = knownCards({ state })

    for (const child of Object.values(cards)) {
      if (!child.parentId) {
        continue
      }

      let ancestor = child.parentId
      const visited = new Set([child.id])

      while (cards[ancestor]?.parentId && !visited.has(ancestor)) {
        visited.add(ancestor)
        ancestor = cards[ancestor]!.parentId!
      }

      if (visited.has(ancestor)) {
        continue
      }

      const siblings = children.get(ancestor) ?? []
      siblings.push(child); children.set(
        ancestor,
        siblings,
      )
    }

    cached = {
      actions,
      children,
      tasks: new Map(),
    }
    rollups.set(
      state,
      cached,
    )
  }

  const previous = cached.tasks.get(card.id)

  if (previous) {
    return previous
  }

  const save = ({ result }: { result: Rollup }) => {
    cached.tasks.set(
      card.id,
      result,
    )

    return result
  }

  const observed = observedStatus({
    card,
    state,
    action: actions[card.id],
  })
  const children = cached.children.get(card.id) ?? []

  if (!children.length) {
    return save({
      result: {
        status: observed,
        children,
        done: 0,
      },
    })
  }

  const parts = children.map(child => observedStatus({
    card: child,
    state,
    action: actions[child.id],
  }))
  const done = parts.filter(part => part.kind === 'done').length
  let status: ObservedStatus
  const needsYou = [
    observed,
    ...parts,
  ].find(part => part.kind === 'needs-you')
  const running = [
    observed,
    ...parts,
  ].find(part => part.kind === 'working')

  if (needsYou) {
    status = {
      ...needsYou,
      text: 'waiting for you',
    }
  } else if (running) {
    status = running
  } else if (observed.kind === 'done' || done === children.length) {
    status = observed
  } else {
    status = {
      kind: 'waiting',
      text: 'waiting',
      details: 'Sub-tasks remain',
    }
  }

  return save({
    result: {
      status,
      children,
      done,
    },
  })
}

export function projectColumns({
  state,
  cards,
  actions,
  order,
}: {
  state: TitanState
  cards: Card[]
  actions: Record<string, CurrentAction>
  order: string[]
}) {
  const columns = new Map<string, ProjectColumnData>([
    [
      IDEAS_COLUMN,
      {
        id: IDEAS_COLUMN,
        title: 'Ideas',
        repositories: [],
        cards: [],
      },
    ],
  ])

  for (const project of state.projects ?? []) {
    const hasTasks = cards.some(card => card.project === project.name)

    if (project.detached && !hasTasks) {
      continue
    }

    const group = projectGroup({ project })
    const column = columns.get(group.id) ?? {
      id: group.id,
      title: group.name,
      repositories: [],
      cards: [],
    }
    column.repositories.push(project.name)
    columns.set(
      group.id,
      column,
    )
  }

  const columnOf = ({ card }: { card: Card }) => {
    const id = taskProjectGroup({
      state,
      card,
    })
    const column = columns.get(id) ?? {
      id,
      title: projectTitle({ project: id }),
      repositories: [id],
      cards: [],
    }
    columns.set(
      id,
      column,
    )

    return column
  }

  for (const card of cards) {
    if (card.parentId && cards.some(parent => parent.id === card.parentId)) {
      continue
    }

    columnOf({ card }).cards.push(card)
  }

  for (const column of columns.values()) {
    const statuses = column.cards.map(card => taskRollup({
      state,
      card,
      actions,
    }).status.kind)
    column.needsYou = statuses.filter(kind => kind === 'needs-you').length
    column.running = statuses.filter(kind => kind === 'working').length
    column.cards.sort((
      a,
      b,
    ) => compareTasks({
      a,
      b,
    }))
  }

  return [...columns.values()].sort((
    a,
    b,
  ) => {
    if (a.id === IDEAS_COLUMN) {
      return -1
    }

    if (b.id === IDEAS_COLUMN) {
      return 1
    }

    const first = order.indexOf(a.id), second = order.indexOf(b.id)

    return (first < 0 ? order.length : first) - (second < 0 ? order.length : second)
  })
}
