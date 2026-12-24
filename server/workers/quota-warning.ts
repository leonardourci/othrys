import { applyDecision } from '#core/decision.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { readSettings } from '#settings/store.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { quotaLeft } from './quota-state.ts'
import type { PlanWindow } from './provider.ts'

export async function recordQuotaWarnings({
  titanId,
  account,
  limits,
}: {
  titanId: string
  account?: string
  limits?: PlanWindow[]
}): Promise<void> {
  const threshold = readSettings({ titanId }).settings.quotaWarningPercent

  if (!account || !threshold || !limits?.length) {
    return
  }

  for (const limit of limits) {
    const remaining = Math.max(
      0,
      Math.round(100 - limit.used),
    )

    if (!Number.isFinite(remaining) || remaining === 0 || remaining > threshold) {
      continue
    }

    const reset = limit.resetsAt && Number.isFinite(Date.parse(limit.resetsAt))
      ? new Date(limit.resetsAt) : undefined
    const window = reset?.toISOString() ?? 'unknown'

    if (reset && reset.getTime() <= Date.now()) {
      continue
    }

    const id = `quota-warning:${account}:${encodeURIComponent(limit.label)}:${window}`

    if (loadTitan({ titanId }).state.eventIds[id] !== undefined) {
      continue
    }

    const text = quotaLeft({
      account,
      labels: loadTitan({ titanId }).state.accountLabels,
      limit: limit.label,
      left: remaining,
      resetsAt: reset?.toISOString(),
    })
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        if (writer.state.eventIds[id] !== undefined) {
          return
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: {
              actor: 'othrys',
              at: new Date().toISOString(),
              id,
            },
            change: {
              type: 'titan.message',
              data: {
                action: 'worker',
                kind: 'divider',
                text,
                titan: writer.state.config!.titan.id,
              },
            },
          }),
        })
      },
    })
  }
}
