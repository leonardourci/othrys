import type { TitanState } from '#core/model.ts'
import { applyDecision } from '#core/decision.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { readSettings } from '#settings/store.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { Card } from '#tasks/model.ts'
import { accountUsers, withoutAccountUsers } from './account-users.ts'
import { agentActivity } from './activity.ts'
import { titanAgentInUse } from './quota-observation.ts'
import { quotaLeft, quotaLimitApplies } from './quota-state.ts'
import type { PlanWindow } from './provider.ts'

const warningPrefix = ({ account }: { account: string }) => `quota-warning:${account}:`

const RESET_IN_ID = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/

export function unreadActiveQuotaWarnings({
  state,
  task,
  account,
}: {
  state: TitanState
  task: string
  account?: string
}): TitanMessage[] {
  if (!account) {
    return []
  }

  return (state.titanMessages ?? []).filter(message => {
    const warning = message.task === task && message.id.startsWith(warningPrefix({ account }))
    const reset = RESET_IN_ID.exec(message.id)?.[0]
    const over = reset !== undefined && Date.parse(reset) <= Date.now()

    return warning && !message.received && !over
  })
}

function workersOn({
  state,
  account,
  limit,
  task,
}: {
  state: TitanState
  account: string
  limit: string
  task?: string
}): Card[] {
  return Object.values(state.cards).filter(card => {
    const working = card.id === task || agentActivity({
      card,
      cards: state.cards,
      sessions: state.sessions,
      ownSessionOnly: true,
    }) === 'working'

    const onAccount = card.id !== TITAN_CARD && card.agent?.account === account

    return onAccount && working && quotaLimitApplies({
      limit,
      model: card.settings?.model,
    })
  })
}

export async function recordQuotaWarnings({
  titanId,
  task,
  account,
  limits,
}: {
  titanId: string
  task?: string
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

    const id = `${warningPrefix({ account })}${encodeURIComponent(limit.label)}:${window}`

    const state = loadTitan({ titanId }).state
    const workers = workersOn({
      state,
      account,
      limit: limit.label,
      task,
    })
    const titanAgent = titanAgentInUse({ state })
    const titan = task === TITAN_CARD || titanAgent?.account === account && quotaLimitApplies({
      limit: limit.label,
      model: titanAgent.model,
    })

    if (!titan && !workers.length) {
      continue
    }

    const users = accountUsers({
      titan,
      cards: workers,
    })
    const lines = [
      TITAN_CARD,
      ...workers.map(worker => worker.id),
    ].map(card => ({
      card,
      id: card === TITAN_CARD ? id : `${id}:${card}`,
    })).filter(line => state.eventIds[line.id] === undefined)

    if (!lines.length) {
      continue
    }

    await withWriter({
      titanId,
      fn: ({ writer }) => {
        const shown = writer.state.titanMessages?.find(message => message.id === id)?.text
        const text = shown ? withoutAccountUsers({ text: shown }) : quotaLeft({
          account,
          labels: writer.state.accountLabels,
          limit: limit.label,
          left: remaining,
          resetsAt: reset?.toISOString(),
        })

        for (const line of lines) {
          if (writer.state.eventIds[line.id] !== undefined) {
            continue
          }

          applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              cardId: TITAN_CARD,
              meta: {
                actor: 'othrys',
                at: new Date().toISOString(),
                id: line.id,
              },
              change: {
                type: 'titan.message',
                data: {
                  action: 'worker',
                  kind: 'divider',
                  text: line.card === TITAN_CARD ? `${text}${users}` : text,
                  titan: writer.state.config!.titan.id,
                  ...(line.card === TITAN_CARD ? {} : { task: line.card }),
                },
              },
            }),
          })
        }
      },
    })
  }
}
