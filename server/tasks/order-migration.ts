import { withWriter } from '#core/writer.ts'
import { base } from '#core/command-meta.ts'
import type { Card } from './model.ts'
import type { TitanState } from '#core/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { cardStatus } from './card-status.ts'
import { compareTasks, taskProjectGroup } from './order.ts'
import { isManagedTask, rankOf } from './select.ts'

// Preserve the old display order once; activity never participates in later ordering.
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

export async function migrateTaskOrder({ titanId }: { titanId: string }): Promise<void> {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const state = writer.state

      if (state.manualTaskOrder) {
        return
      }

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

          return priority || (a.parentId ? rank : compareTasks(
            a,
            b,
          ))
        })

        for (const [
          index,
          card,
        ] of siblings.entries()) {
          ranks[card.id] = index
        }
      }

      writer.append({
        event: {
          ...base({
            state,
            cardId: TITAN_CARD,
            meta: {
              actor: 'migration',
              at: new Date().toISOString(),
            },
          }),
          type: 'titan.task-order-migrated',
          data: { ranks },
        },
      })
    },
  })
}
