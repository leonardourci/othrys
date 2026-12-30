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
  const beforeIndex = others.findIndex(item => item.id === before || item.key === before)
  const at = before ? beforeIndex : others.length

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

const handOrdered = ({
  state,
  cards,
}: {
  state: TitanState
  cards: Card[]
}) => cards.some(card => card.arranged || state.chosenOrder?.[card.id])

const pinnedFirst = ({ cards }: { cards: Card[] }) => [
  ...cards.filter(card => card.pinned),
  ...cards.filter(card => !card.pinned),
]

export function shownTasks({
  state,
  cards,
}: {
  state: TitanState
  cards: Card[]
}): Card[] {
  return pinnedFirst({
    cards: orderedTasks({
      state,
      cards,
    }),
  })
}

function orderedTasks({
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

  if (handOrdered({
    state,
    cards: ranked,
  })) {
    return ranked
  }

  const known = knownCards({ state })
  const childrenOf: Record<string, Card[]> = {}

  for (const child of Object.values(known)) {
    if (child.parentId) {
      childrenOf[child.parentId] ??= []
      childrenOf[child.parentId]!.push(child)
    }
  }

  const places = new Map(ranked.map(card => [
    card.id,
    statePlace({
      card,
      children: childrenOf[card.id] ?? [],
      cards: known,
    }),
  ]))

  return ranked.sort((
    a,
    b,
  ) => places.get(a.id)! - places.get(b.id)!)
}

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

export function firstArrangement({
  state,
  card,
  before,
  saved = false,
}: {
  state: TitanState
  card: Card
  before?: string
  saved?: boolean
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

  if (handOrdered({
    state,
    cards: siblings,
  })) {
    return undefined
  }

  if (saved) {
    return Object.fromEntries(siblings.map(item => [
      item.id,
      rankOf({ card: item }),
    ]))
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

export function placedByChoice({
  state,
  card,
}: {
  state: TitanState
  card: Pick<Card, 'id' | 'parentId' | 'project' | 'rank' | 'createdSeq'>
}): boolean {
  const { rank } = card

  if (rank === undefined) {
    return false
  }

  const group = taskProjectGroup({
    state,
    card,
  })

  return Object.values(state.cards).some(older => older.id !== card.id
    && !isManagedTask({ card: older }) && older.parentId === card.parentId
    && older.createdSeq < card.createdSeq && older.rank !== undefined && older.rank < rank
    && taskProjectGroup({
      state,
      card: older,
    }) === group)
}

export function joinsHandOrder({
  state,
  card,
}: {
  state: TitanState
  card: Pick<Card, 'id' | 'parentId' | 'project'>
}): boolean {
  const group = taskProjectGroup({
    state,
    card,
  })

  return handOrdered({
    state,
    cards: Object.values(state.cards).filter(item => item.id !== card.id
      && item.parentId === card.parentId && taskProjectGroup({
      state,
      card: item,
    }) === group),
  })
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
    && !isManagedTask({ card: item }) && taskProjectGroup({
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
