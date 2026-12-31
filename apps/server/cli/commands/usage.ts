import { defineCommand, UsageError } from '#cli/define-command.ts'
import { accountsUsage, accountView, keptUsages, PERIODS, spentUsage } from '#accounts/usage.service.ts'

export const usageCommand = defineCommand({
  name: 'usage',
  summary: 'Shows each account: how much is left, when it resets, when it runs out at this pace.',
  example: 'othrys usage',
  flags: {
    period: {
      type: 'choice',
      values: PERIODS,
      description: 'Also show what was spent in tokens by Titan, project and account, and on drawings and computer use, since the period began; a week starts on Sunday.',
    },
    refresh: {
      type: 'boolean',
      description: 'Read every account now instead of using a reading up to 5 minutes old, except one the vendor asked to wait.',
    },
    kept: {
      type: 'boolean',
      description: 'Show the last reading of each account without reading any.',
    },
  },
  check: ({ input }) => {
    if (input.kept && input.refresh) {
      throw new UsageError({
        message: '--kept and --refresh exclude each other',
        fix: 'Pass one of them',
      })
    }
  },
  run: async ({ input }) => {
    const refresh = input.refresh === true
    const usages = input.kept ? keptUsages() : await accountsUsage({ refresh })

    return {
      accounts: usages.map(usage => accountView({ usage })),
      ...(input.period ? { spent: spentUsage({ period: input.period }) } : {}),
    }
  },
  hints: () => ['Run `othrys dispatch` to see which model and account each level would start on'],
})
