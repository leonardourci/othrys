import { randomUUID } from 'node:crypto'
import { base, type Meta } from '#cli/command-meta.ts'
import { applyDecision, decided } from '#store/decision.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import type { ComputerDecision } from '#tasks/model.ts'
import { decideNote } from '#tasks/notes.ts'
import { taskDone } from '#tasks/select.ts'
import { COMPUTER_SERVER } from './model.ts'

interface Place {
  titanId: string
  task: string
}

const cardOf = ({
  titanId,
  task,
}: Place) => loadTitan({ titanId }).state.cards[task]

export function decisionFor({ ...place }: Place): ComputerDecision {
  return cardOf(place)?.computer ?? {}
}

export function isOver({ ...place }: Place): boolean {
  const card = cardOf(place)

  return !card || taskDone({ card })
}

// Keeps what the owner decided about a task and the computer on the task itself, with a line in its Activity.
export const keepDecision = ({
  titanId,
  task,
  text,
  computer,
  noteId = randomUUID(),
  meta,
}: Place & {
  text: string
  computer?: ComputerDecision
  noteId?: string
  meta: Meta
}) => withWriter({
  titanId,
  fn: ({ writer }) => {
    const card = writer.state.cards[task]

    if (!card) {
      return
    }

    if (computer) {
      applyDecision({
        writer,
        decision: decided({
          state: writer.state,
          meta,
          event: {
            ...base({
              state: writer.state,
              meta,
              cardId: task,
            }),
            type: 'task.edited',
            data: {
              key: card.key,
              computer,
              before: { computer: card.computer ?? null },
            },
          },
        }),
      })
    }

    applyDecision({
      writer,
      decision: decideNote({
        state: writer.state,
        ref: task,
        note: {
          kind: 'context',
          source: COMPUTER_SERVER,
          text,
        },
        meta: {
          ...meta,
          id: noteId,
        },
      }),
    })
  },
})
