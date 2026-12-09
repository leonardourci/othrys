import type { NewTitanDefaults, AgentDefaults } from '#settings/model.ts'
import type { Harness } from '#workers/dispatch-config.ts'

const BUILT_IN: AgentDefaults = { mode: 'bypassPermissions' }

// What a new Titan on this account starts with, field by field: the account's default, its provider's, then Othrys's.
export function newTitanSettings({
  defaults,
  harness,
  account,
}: {
  defaults: NewTitanDefaults
  harness: Harness
  account?: string
}): AgentDefaults {
  return {
    ...BUILT_IN,
    ...defaults[harness],
    ...account ? defaults.accounts?.[account] : undefined,
  }
}
