import { withWriter } from '#app/writer.ts'
import type { TitanProject } from '#projects/model.ts'
import { titanEvent } from '#titan/titan.ts'

export async function appendOldProject({
  titanId,
  project,
}: {
  titanId: string
  project: TitanProject
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const decision = titanEvent({
        state: writer.state,
        meta: {
          at: new Date().toISOString(),
          actor: 'web',
        },
        cardId: '$projects',
        change: {
          type: 'titan.project',
          data: {
            before: null,
            after: project,
            sharedWith: [],
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}

// A card whose project a 0.1 log saved as the repository folder.
export async function appendOldCardProject({
  titanId,
  card,
  path,
}: {
  titanId: string
  card: string
  path: string
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const decision = titanEvent({
        state: writer.state,
        meta: {
          at: new Date().toISOString(),
          actor: 'web',
        },
        cardId: card,
        change: {
          type: 'task.project',
          data: {
            before: null,
            after: path,
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}
