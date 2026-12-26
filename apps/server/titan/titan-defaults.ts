import type { AgentDefaults, TitanDefaults } from '#settings/model.ts'
import type { Harness } from '#accounts/dispatch-config.ts'

export function defaultsForTitan({
  defaults,
  harness,
  account,
}: {
  defaults: TitanDefaults
  harness: Harness
  account?: string
}): AgentDefaults {
  const providerDefaults = defaults[harness]
  const accountDefaults = account ? defaults.accounts?.[account] : undefined
  const combined = {
    ...providerDefaults,
    ...accountDefaults,
  }
  delete combined.mode

  return combined
}
