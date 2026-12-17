import type { Decision, TitanState } from '#core/model.ts'
import type { Meta } from '#core/command-meta.ts'
import { allowed } from '#workers/dispatch.ts'
import { fallbackAccount } from '#workers/dispatch-check.ts'
import type { AgentRef } from '#workers/model.ts'
import { harnessOf } from '#workers/providers.ts'
import { decideNote } from '#tasks/notes.ts'
import { TITAN_CARD } from './identity.ts'

export function decideUseWarning({
  state,
  titanId,
  use,
  agent,
  model,
  ranBefore,
  deliveryId,
  meta,
}: {
  state: TitanState
  titanId: string
  use?: string[]
  agent: AgentRef
  model?: string
  ranBefore?: {
    account?: string
    model?: string
  }
  deliveryId: string
  meta: Meta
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
    && ranBefore.account === agent.account
    && ranBefore.model === model

  if (runsAsBefore) {
    return undefined
  }

  const runsOn = model ? `${account} ${model}` : account

  return decideNote({
    state,
    ref: TITAN_CARD,
    note: {
      kind: 'context',
      source: 'othrys:dispatch-use',
      text: `Titan runs on ${runsOn}, which is outside titans.${titanId}.dispatch.use`,
    },
    meta: {
      ...meta,
      id: `use-warning:${deliveryId}`,
    },
  })
}
