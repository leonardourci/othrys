import { defineCommand } from '#cli/define-command.ts'
import { upgradeCheck } from '#core/server-state.ts'

export const checkUpgradeCommand = defineCommand({
  name: 'check-upgrade',
  summary: 'Checks for an Othrys upgrade now, unless a check is running or started less than 5 minutes ago.',
  example: 'othrys check-upgrade',
  flags: {},
  run: () => upgradeCheck.ask?.() ?? { check: 'none: no Othrys server is running' },
})
