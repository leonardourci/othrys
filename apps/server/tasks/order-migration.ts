import { withWriter, type Writer } from '#store/writer.ts'
import { readEvents } from '#store/event-log.ts'
import { base } from '#cli/command-meta.ts'
import type { Card } from './model.ts'
import type { TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { cardStatus } from './card-status.ts'
import { compareTasks, taskProjectGroup, placedByChoice } from './order.ts'
import { isManagedTask, rankOf } from './select.ts'

function legacyPriority({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): number {
  const kinds = [
    card,
    ...Object.values(state.cards).filter(child => {
      if (card.parentId) {
        return false
      }

      const visited = new Set([child.id])
      let parent = child.parentId

      while (parent && !visited.has(parent)) {
        if (parent === card.id) {
          return true
        }

        visited.add(parent)
        parent = state.cards[parent]?.parentId
      }

      return false
    }),
  ].map(item => cardStatus({
    card: item,
    cards: state.cards,
  }).kind)

  if (kinds.includes('needs-you')) {
    return 0
  }

  if (kinds.includes('working')) {
    return 1
  }

  return kinds[0] === 'done' ? 3 : 2
}

export function legacyTaskRanks({ state }: { state: TitanState }): Record<string, number> {
  const groups = new Map<string, Card[]>()

  for (const card of Object.values(state.cards)) {
    if (isManagedTask({ card })) {
      continue
    }

    let root = card
    const visited = new Set([root.id])

    while (root.parentId && state.cards[root.parentId] && !visited.has(root.parentId)) {
      root = state.cards[root.parentId]!
      visited.add(root.id)
    }

    const key = card.parentId ? `children:${root.id}` : `roots:${taskProjectGroup({
      state,
      card,
    })}`
    const siblings = groups.get(key) ?? []
    siblings.push(card)
    groups.set(
      key,
      siblings,
    )
  }

  const ranks: Record<string, number> = {}

  for (const siblings of groups.values()) {
    const priorities = new Map(siblings.map(card => [
      card.id,
      legacyPriority({
        state,
        card,
      }),
    ]))
    siblings.sort((
      a,
      b,
    ) => {
      const priority = priorities.get(a.id)! - priorities.get(b.id)!
      const rank = rankOf({ card: a }) - rankOf({ card: b })

      return priority || (a.parentId ? rank : compareTasks({
        a,
        b,
      }))
    })

    for (const [
      index,
      card,
    ] of siblings.entries()) {
      ranks[card.id] = index
    }
  }

  return ranks
}

type Listed = Pick<Card, 'id' | 'parentId' | 'project' | 'rank' | 'createdSeq'>

// The cards whose place in their current list someone chose, read from the logs. Where an older event
// cannot say whether a move out of a parent was dragged, it counts as chosen.
function chosenCards({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Set<string> {
  const chosen = new Set<string>()
  const listed: Record<string, Listed> = {}
  // Only these types: the whole history of a long-used home is gigabytes.
  const events = readEvents({
    titanId,
    types: [
      'task.created',
      'task.edited',
      'task.moved-in',
      'titan.task-order-migrated',
    ],
  })

  for (const event of events) {
    if (event.type === 'titan.task-order-migrated') {
      for (const [
        id,
        rank,
      ] of Object.entries(event.data.ranks)) {
        if (listed[id]) {
          listed[id].rank = rank ?? undefined
        }
      }
    } else if (event.type === 'task.moved-in') {
      chosen.delete(event.cardId)
    } else if (event.type === 'task.created') {
      const card: Listed = {
        id: event.cardId,
        parentId: event.data.parentId,
        project: event.data.project,
        rank: event.data.rank,
        createdSeq: event.seq,
      }
      listed[card.id] = card

      if (placedByChoice({
        state: {
          ...state,
          cards: listed as TitanState['cards'],
        },
        card,
      })) {
        chosen.add(card.id)
      }
    } else if (event.type === 'task.edited') {
      const {
        rank,
        parentId,
        project,
        before = {},
      } = event.data
      const card = listed[event.cardId] ??= {
        id: event.cardId,
        createdSeq: event.seq,
      }
      card.rank = rank === undefined ? card.rank : rank ?? undefined
      card.parentId = parentId === undefined ? card.parentId : parentId ?? undefined
      card.project = project === undefined ? card.project : project ?? undefined
      const movedList = 'parentId' in before || 'project' in before
      const ranked = typeof rank === 'number' && (parentId === null || 'rank' in before)

      if (movedList) {
        chosen.delete(event.cardId)
      }

      if (ranked && !state.undone[event.id] && !event.undoes) {
        chosen.add(event.cardId)
      }
    }
  }

  return chosen
}

// Cards the version before this one placed after a rollback: its rank differs from the one seen
// here, or it created the card out of newest-first order.
function placedSince({ state }: { state: TitanState }): string[] {
  return Object.values(state.cards).filter(card => !card.arranged && card.rank !== undefined
    && (card.rankSeen === undefined ? placedByChoice({
      state,
      card,
    }) : card.rank !== card.rankSeen))
    .map(card => card.id)
}

function recordRanks({
  writer,
  actor,
  ranks,
}: {
  writer: Writer
  actor: 'migration' | 'drag-history'
  ranks: Record<string, number>
}): void {
  writer.append({
    event: {
      ...base({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          actor,
          at: new Date().toISOString(),
        },
      }),
      type: 'titan.task-order-migrated',
      data: { ranks },
    },
  })
}

export async function migrateTaskOrder({ titanId }: { titanId: string }): Promise<void> {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!writer.state.manualTaskOrder) {
        recordRanks({
          writer,
          actor: 'migration',
          ranks: legacyTaskRanks({ state: writer.state }),
        })
      }

      const state = writer.state
      const chosen = state.dragsRecorded ? placedSince({ state }) : [
        ...chosenCards({
          titanId,
          state,
        }),
      ]

      if (state.dragsRecorded && !chosen.length) {
        return
      }

      recordRanks({
        writer,
        actor: 'drag-history',
        ranks: Object.fromEntries(chosen.flatMap(id => {
          const rank = state.cards[id]?.rank

          return rank === undefined ? [] : [
            [
              id,
              rank,
            ] as const,
          ]
        })),
      })
    },
  })
}
