import type { NewTitanDefaults, AgentDefaults } from '#settings/model.ts'
import type { Harness } from '#workers/dispatch-config.ts'

const BUILT_IN_DEFAULTS: AgentDefaults = { mode: 'bypassPermissions' }

export function newTitanSettings({
  defaults,
  harness,
  account,
}: {
  defaults: NewTitanDefaults
  harness: Harness
  account?: string
}): AgentDefaults {
  const providerDefaults = defaults[harness]
  const accountDefaults = account ? defaults.accounts?.[account] : undefined

  return {
    ...BUILT_IN_DEFAULTS,
    ...providerDefaults,
    ...accountDefaults,
  }
}
