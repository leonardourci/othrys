import { withWriter } from '#core/writer.ts'
import { base } from '#core/command-meta.ts'
import { viewFor } from '#preferences/view.ts'
import type { TitanProject } from '#projects/model.ts'
import { applyDecision } from '#core/decision.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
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

// The owner's messages as versions before 2026-12-22 left them: no receipt and no delivery record, although Titan answered them.
export async function appendOldMessages({
  titanId,
  texts,
}: {
  titanId: string
  texts: string[]
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      for (const text of texts) {
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'web',
            },
            cardId: '$all',
            change: {
              type: 'titan.message',
              data: {
                action: 'send',
                text,
                titan: titanConfig({ state: writer.state }).titan.id,
              },
            },
          }),
        })
      }
    },
  })
}

// Every message without a receipt waits for quota, as versions before 2026-12-24 recorded when an account ran out.
export async function markEveryOldMessage({ titanId }: { titanId: string }) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      for (const message of writer.state.titanMessages ?? []) {
        if (message.actor === 'othrys' || message.received || message.quotaWaiting) {
          continue
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'othrys',
            },
            cardId: TITAN_CARD,
            change: {
              type: 'titan.input',
              data: {
                message: message.id,
                state: 'quota-waiting',
              },
            },
          }),
        })
      }
    },
  })
}
