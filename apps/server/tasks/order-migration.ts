import { withWriter, type Writer } from '#store/writer.ts'
import { readEvents } from '#store/event-log.ts'
import { base } from '#cli/command-meta.ts'
import type { Card } from './model.ts'
import type { TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { cardStatus } from './card-status.ts'
import { compareTasks, taskProjectGroup } from './order.ts'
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

// The cards whose place in their current list the owner or Titan chose by a drag, read from the logs.
function draggedCards({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Set<string> {
  const dragged = new Set<string>()

  for (const event of readEvents({ titanId })) {
    if (event.type === 'task.moved-in') {
      dragged.delete(event.cardId)
    }

    if (event.type !== 'task.edited' || state.undone[event.id] || event.undoes) {
      continue
    }

    const {
      rank,
      before = {},
    } = event.data

    if ('parentId' in before || 'project' in before) {
      dragged.delete(event.cardId)
    } else if (typeof rank === 'number' && 'rank' in before) {
      dragged.add(event.cardId)
    }
  }

  return dragged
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

      if (writer.state.dragsRecorded) {
        return
      }

      const state = writer.state
      const dragged = draggedCards({
        titanId,
        state,
      })
      recordRanks({
        writer,
        actor: 'drag-history',
        ranks: Object.fromEntries([...dragged].flatMap(id => {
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
