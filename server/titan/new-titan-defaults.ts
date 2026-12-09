import type { NewTitanDefaults, AgentDefaults } from '#settings/model.ts'
import { permissionModes } from '#settings/schema.ts'
import type { Harness } from '#workers/dispatch-config.ts'

const BUILT_IN_MODE = 'bypassPermissions'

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
  const accountMode = accountDefaults?.mode
  const supportedAccountMode = accountMode && permissionModes({ harness }).includes(accountMode)
    ? accountMode : undefined

  return {
    ...providerDefaults,
    ...accountDefaults,
    mode: supportedAccountMode ?? providerDefaults?.mode ?? BUILT_IN_MODE,
  }
}
