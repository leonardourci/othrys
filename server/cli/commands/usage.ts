import { defineCommand } from '#cli/define-command.ts'
import { accountsUsage } from '#usage/usage.service.ts'

export const usageCommand = defineCommand({
  name: 'usage',
  summary: 'Shows each account: how much is left, when it resets, when it runs out at this pace and the order dispatch picks it in.',
  example: 'othrys usage',
  flags: {
    refresh: {
      type: 'boolean',
      description: 'Read every account now instead of using a reading up to 5 minutes old.',
    },
  },
  run: async ({ input }) => ({
    accounts: (await accountsUsage({ refresh: input.refresh === true })).map(({
      name,
      label,
      provider,
      folder,
      reading,
      pick,
    }) => {
      const runway = reading?.effective?.runway
      const left = reading?.effective?.effectivePercentRemaining

      return {
        name,
        label,
        provider,
        folder,
        state: reading === undefined ? 'not read' : reading.failed ? 'unreadable' : reading.auth,
        ...(reading?.plan ? { plan: reading.plan } : {}),
        ...(left === undefined ? {} : { left }),
        windows: reading?.windows ?? [],
        ...(runway?.status === 'projected_exhaustion' && runway.projectedExhaustedAt ? { runsOutAt: runway.projectedExhaustedAt } : {}),
        ...(pick === undefined ? {} : { pick }),
        ...(reading ? { readAt: new Date(reading.readAt).toISOString() } : {}),
      }
    }),
  }),
  hints: () => ['Run `othrys dispatch --level medium` to see which account a task would start on'],
})
