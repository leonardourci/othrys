import { commit } from '#core/cli-support.ts'
import { base } from '#core/command-meta.ts'
import { decided } from '#core/decision.ts'
import { findCard } from '#tasks/push-rules.ts'

export async function seeDrawing({
  titanId,
  task,
  name,
  number,
}: {
  titanId: string
  task: string
  name: string
  number: number
}): Promise<void> {
  await commit({
    titanId,
    meta: {
      actor: 'web',
      at: new Date().toISOString(),
    },
    intent: {
      type: 'task.drawing-seen',
      card: task,
    },
    decide: ({
      state,
      meta,
    }) => {
      const drawing = findCard({
        state,
        ref: task,
      }).drawings?.find(shown => shown.name === name)
      const newlySeen = drawing?.versions.some(version => version.number === number)
        && number > (drawing.seen ?? 0)

      if (!newlySeen) {
        return { skipped: 'unchanged' }
      }

      return decided({
        state,
        meta,
        event: {
          ...base({
            state,
            meta,
            cardId: task,
          }),
          type: 'task.drawing-seen',
          data: {
            name,
            number,
          },
        },
      })
    },
  })
}
