import { effectiveDispatch } from './dispatch-config.ts'
import { levelSetting } from './levels.ts'
import { harnessOf } from '#agents/providers.ts'
import { loadTitan } from '#store/store.ts'
import { requireOwnerRequest } from '#tasks/owner-ask.ts'

export function requirePremiumRequest({
  titanId,
  actor,
  at,
  level,
  harness,
  account,
  model,
  ask,
  message,
}: {
  titanId: string
  actor: string
  at: string
  level?: string
  harness?: string
  account?: string
  model?: string
  ask?: string
  message?: string
}): void {
  const dispatch = effectiveDispatch()
  const accountProvider = account ? dispatch.accounts[account]?.provider : undefined
  const accountHarness = accountProvider === undefined
    ? undefined
    : harnessOf({ provider: accountProvider })
  const provider = harness ?? accountHarness
  const premium = levelSetting({
    dispatch: dispatch.dispatch,
    level: 'premium',
  })
  const premiumModel = model !== undefined && premium.models.some(candidate =>
    candidate.model === model && (provider === undefined || candidate.harness === provider))

  if (level !== 'premium' && !premiumModel) {
    return
  }

  requireOwnerRequest({
    state: loadTitan({ titanId }).state,
    actor,
    at,
    ask,
    message,
    reason: 'Premium workers start only on the owner’s request',
  })
}
