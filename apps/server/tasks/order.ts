import type { TitanState } from '#store/model.ts'
import type { Card } from './model.ts'
import { projectGroup } from '#projects/groups.ts'
import { TitanError } from '#store/errors.ts'
import { knownCards, isManagedTask, liveTask, rankOf, rankWithin } from './select.ts'
import { cardStatus } from './card-status.ts'

export function taskProjectGroup({
  state,
  card,
}: {
  state: TitanState
  card: Pick<Card, 'id' | 'parentId' | 'project'>
}) {
  let root = card
  const visited = new Set([card.id])
  const cards = knownCards({ state })

  while (root.parentId) {
    const parent = cards[root.parentId]

    if (!parent || visited.has(parent.id)) {
      break
    }

    visited.add(parent.id)
    root = parent
  }

  const label = root.project
  const project = state.projects?.find(project => project.name === label)

  return project ? projectGroup({ project }).id : 'ideas'
}

export function taskRank({
  state,
  card,
  before,
}: {
  state: TitanState
  card: Pick<Card, 'id' | 'parentId' | 'project' | 'rank' | 'createdSeq'>
  before?: string
}): number {
  const group = taskProjectGroup({
    state,
    card,
  })
  const others = Object.values(state.cards).filter(item => item.id !== card.id
    && item.parentId === card.parentId && taskProjectGroup({
    state,
    card: item,
  }) === group)
    .sort((
      a,
      b,
    ) => compareTasks({
      a,
      b,
    }))
  // Without a hand order a card joins at its age's place, so the list does not read as dragged.
  const older = others.findIndex(item => item.createdSeq < card.createdSeq)
  const unplaced = handOrdered({ cards: others }) || older < 0 ? others.length : older
  const at = before ? others.findIndex(item => item.id === before || item.key === before) : unplaced

  if (at < 0) {
    throw new TitanError({
      message: 'Reorder tasks within their project and parent',
      code: 'CONFLICT',
    })
  }

  return rankWithin({
    card,
    others,
    at,
  })
}

// A list is in hand order once one of its cards was dragged. New cards go to the top, so ranks that
// no longer run newest first also mean someone ordered them, before drags were marked.
function handOrdered({ cards }: { cards: Card[] }): boolean {
  const ranked = cards.filter(card => card.rank !== undefined)

  return cards.some(card => card.arranged)
    || ranked.some((
      card,
      index,
    ) => index > 0 && card.createdSeq > ranked[index - 1]!.createdSeq)
}

// The order one list of siblings is shown in: hand order when it has one, otherwise by state.
export function shownTasks({
  state,
  cards,
}: {
  state: TitanState
  cards: Card[]
}): Card[] {
  const ranked = cards.toSorted((
    a,
    b,
  ) => compareTasks({
    a,
    b,
  }))

  if (handOrdered({ cards: ranked })) {
    return ranked
  }

  const known = knownCards({ state })
  const family = Object.values(known)
  const places = new Map(ranked.map(card => [
    card.id,
    statePlace({
      card,
      children: family.filter(child => child.parentId === card.id),
      cards: known,
    }),
  ]))

  return ranked.sort((
    a,
    b,
  ) => places.get(a.id)! - places.get(b.id)!)
}

// Needs the owner first, done last, everything else between.
function statePlace({
  card,
  children,
  cards,
}: {
  card: Card
  children: Card[]
  cards: Record<string, Card>
}): number {
  const [
    own,
    ...parts
  ] = [
    card,
    ...children,
  ].map(item => cardStatus({
    card: item,
    cards,
  }))
  const all = [
    own!,
    ...parts,
  ]

  if (all.some(status => status.kind === 'needs-you' || status.waitingParty === 'owner')) {
    return 0
  }

  return own!.kind === 'done' && !parts.some(status => status.kind === 'working') ? 2 : 1
}

// The first drag in a list sorted by state writes down the whole order the owner saw. Undefined
// when the list already has a hand order, and empty when the drop changes nothing.
export function firstArrangement({
  state,
  card,
  before,
}: {
  state: TitanState
  card: Card
  before?: string
}): Record<string, number> | undefined {
  const group = taskProjectGroup({
    state,
    card,
  })
  const siblings = Object.values(state.cards).filter(item => liveTask({ card: item })
    && !isManagedTask({ card: item }) && item.parentId === card.parentId && taskProjectGroup({
    state,
    card: item,
  }) === group)
    .sort((
      a,
      b,
    ) => compareTasks({
      a,
      b,
    }))

  if (handOrdered({ cards: siblings })) {
    return undefined
  }

  const shown = shownTasks({
    state,
    cards: siblings,
  })
  const others = shown.filter(item => item.id !== card.id)
  const found = others.findIndex(item => item.id === before || item.key === before)
  const at = before ? found : others.length

  if (at < 0) {
    throw new TitanError({
      message: 'Reorder tasks within their project and parent',
      code: 'CONFLICT',
    })
  }

  const ordered = others.toSpliced(
    at,
    0,
    card,
  )

  if (ordered.every((
    item,
    index,
  ) => item.id === shown[index]?.id)) {
    return {}
  }

  return Object.fromEntries(ordered.map((
    item,
    index,
  ) => [
    item.id,
    index,
  ]))
}

export function compareTasks({
  a,
  b,
}: {
  a: Pick<Card, 'rank' | 'createdSeq' | 'id'>
  b: Pick<Card, 'rank' | 'createdSeq' | 'id'>
}): number {
  return rankOf({ card: a }) - rankOf({ card: b }) || a.id.localeCompare(b.id)
}

export function newTaskRank({
  state,
  card,
  before,
}: {
  state: TitanState
  card: Pick<Card, 'id' | 'parentId' | 'project' | 'rank' | 'createdSeq'>
  before?: string
}): number {
  const first = Object.values(state.cards).filter(item => item.parentId === card.parentId
    && taskProjectGroup({
      state,
      card: item,
    }) === taskProjectGroup({
      state,
      card,
    }))
    .sort((
      a,
      b,
    ) => compareTasks({
      a,
      b,
    }))[0]

  return taskRank({
    state,
    card,
    before: before ?? first?.id,
  })
}
