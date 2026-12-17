import type { Decision, TitanState } from '#core/model.ts'
import { allowed } from '#workers/dispatch.ts'
import { fallbackAccount } from '#workers/dispatch-check.ts'
import type { AgentRef } from '#workers/model.ts'
import { harnessOf } from '#workers/providers.ts'
import { TITAN_CARD } from './identity.ts'
import { titanConfig } from './config.ts'
import { titanEvent } from './titan.ts'
import { useWarningText } from './use-warning-text.ts'

export function decideUseWarning({
  state,
  titanId,
  use,
  agent,
  model,
  ranBefore,
  deliveryId,
  at,
}: {
  state: TitanState
  titanId: string
  use?: string[]
  agent: AgentRef
  model?: string
  ranBefore?: {
    provider: string
    account?: string
    model?: string
  }
  deliveryId: string
  at: string
}): Decision | undefined {
  const provider = harnessOf({ provider: agent.provider })
  const account = agent.account ?? fallbackAccount({ provider })

  if (allowed({
    use,
    name: account,
    provider,
  })) {
    return undefined
  }

  const runsAsBefore = ranBefore !== undefined
    && ranBefore.provider === agent.provider
    && ranBefore.account === agent.account
    && ranBefore.model === model

  if (runsAsBefore) {
    return undefined
  }

  const runsOn = model ? `${account} ${model}` : account

  return titanEvent({
    state,
    cardId: TITAN_CARD,
    meta: {
      id: `use-warning:${deliveryId}`,
      at,
      actor: 'othrys',
    },
    change: {
      type: 'titan.message',
      data: {
        action: 'send',
        titan: titanConfig({
          state,
          id: titanId,
        }).titan.id,
        text: useWarningText({
          titanId,
          running: runsOn,
        }),
      },
    },
  })
}
