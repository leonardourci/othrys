import { withWriter } from '#core/writer.ts'
import { base } from '#core/command-meta.ts'
import { viewFor } from '#preferences/view.ts'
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

// A view saved by a release that still had project column widths.
export async function appendOldView({
  titanId,
  widths,
}: {
  titanId: string
  widths: Record<string, number>
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const before = viewFor({ state: writer.state })
      const workspace = {
        ...before.workspace,
        projectWidths: widths,
      }
      writer.append({
        event: {
          ...base({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'web',
            },
            cardId: '$all',
          }),
          type: 'titan.view',
          data: {
            before,
            after: {
              ...before,
              workspace,
            },
          },
        },
      })
    },
  })
}
