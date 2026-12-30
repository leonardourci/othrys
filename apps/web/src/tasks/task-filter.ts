import type { Card } from '#tasks/model.ts'
import { holdsWords, textWords } from '#chat/text-matches.ts'
import { knownCards, taskDone } from '#tasks/select.ts'
import { taskProjectGroup } from '#tasks/order.ts'
import type { TitanState } from '#store/model.ts'
import type { ObservedStatus } from './observed-status.ts'

export const ALL_DONE = 'all-done'

export const TASK_STATES = [
  {
    value: 'not-started',
    label: 'Not started',
    kind: 'not-started',
  },
  {
    value: 'working',
    label: 'Working',
    kind: 'working',
  },
  {
    value: 'thinking',
    label: 'Thinking',
    kind: 'working',
  },
  {
    value: 'needs-you',
    label: 'Needs you',
    kind: 'needs-you',
  },
  {
    value: 'waiting',
    label: 'Waiting',
    kind: 'waiting',
  },
  {
    value: 'paused',
    label: 'Paused',
    kind: 'paused',
  },
  {
    value: 'blocked',
    label: 'Blocked',
    kind: 'blocked',
  },
  {
    value: 'stopped',
    label: 'Stopped',
    kind: 'stopped',
  },
  {
    value: 'idle',
    label: 'Idle',
    kind: 'idle',
  },
  {
    value: 'error',
    label: 'Error',
    kind: 'error',
  },
  {
    value: 'finished',
    label: 'Finished',
    kind: 'finished',
  },
  {
    value: 'done',
    label: 'Done',
    kind: 'done',
  },
] as const

type TaskState = (typeof TASK_STATES)[number]['value']

const STATES_BY_KIND: Record<string, TaskState> = {
  'needs-you': 'needs-you',
  done: 'done',
  error: 'error',
  working: 'working',
  unknown: 'idle',
}
const STATES_BY_TEXT: Record<string, TaskState> = {
  thinking: 'thinking',
  waiting: 'waiting',
  paused: 'paused',
  blocked: 'blocked',
  stopped: 'stopped',
  idle: 'idle',
  finished: 'finished',
}

const stateOf = ({ status }: { status: ObservedStatus }): TaskState =>
  STATES_BY_TEXT[status.text] ?? STATES_BY_KIND[status.kind] ?? 'not-started'

export interface TaskFilter {
  query: string
  states: string[]
}

export const filtersTasks = ({
  query,
  states,
}: TaskFilter) => states.length > 0 || textWords({ query }).length > 0

const searchedText = ({ card }: { card: Card }) => [
  card.title,
  ...card.tags,
  ...card.links.map(({
    number,
    title,
  }) => `${number ? `#${number}` : ''} ${title ?? ''}`),
].join(' ')

export function matchesFilter({
  filter: {
    query,
    states,
  },
  statusOf,
}: {
  filter: TaskFilter
  statusOf({ card }: { card: Card }): ObservedStatus
}): ({ card }: { card: Card }) => boolean {
  const words = textWords({ query })
  const chosen = new Set(states.includes(ALL_DONE) ? [
    ...states,
    'done',
  ] : states)

  return ({ card }) => {
    const inState = !chosen.size || chosen.has(stateOf({ status: statusOf({ card }) }))

    return inState && holdsWords({
      text: searchedText({ card }),
      words,
    })
  }
}

export const leftBoard = ({ card }: { card: Card }) => card.hidden === true && taskDone({ card })

const offBoardIn = ({
  state,
  column,
}: {
  state: TitanState
  column: string
}) => ({ card }: { card: Card }) => leftBoard({ card }) && taskProjectGroup({
  state,
  card,
}) === column

export const holdsOffBoard = ({ ...place }: {
  state: TitanState
  column: string
}): boolean => {
  const isInColumn = offBoardIn(place)

  return Object.values(knownCards(place)).some(card => isInColumn({ card }))
}

// Newest first; a sub-task whose parent is in the list shows inside its parent instead.
export function doneOffBoard({
  onBoard,
  ...place
}: {
  state: TitanState
  column: string
  onBoard: Card[]
}): Card[] {
  const isInColumn = offBoardIn(place)
  const old = Object.values(knownCards(place)).filter(card => isInColumn({ card }))
  const listed = new Set([
    ...onBoard,
    ...old,
  ].map(card => card.id))

  return old.filter(card => !card.parentId || !listed.has(card.parentId))
    .sort((
      a,
      b,
    ) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
}
