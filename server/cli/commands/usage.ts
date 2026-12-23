import { defineCommand } from '#cli/define-command.ts'
import { accountsUsage, PERIODS, spentUsage } from '#usage/usage.service.ts'
import { signInFor } from '#workers/login-command.ts'

export const usageCommand = defineCommand({
  name: 'usage',
  summary: 'Shows each account: how much is left, when it resets, when it runs out at this pace.',
  example: 'othrys usage',
  flags: {
    period: {
      type: 'choice',
      values: PERIODS,
      description: 'Also show what was spent in tokens by Titan, project and account since the period began; a week starts on Sunday.',
    },
    refresh: {
      type: 'boolean',
      description: 'Read every account now instead of using a reading up to 5 minutes old, except one the vendor asked to wait.',
    },
  },
  run: async ({ input }) => ({
    accounts: (await accountsUsage({ refresh: input.refresh === true })).map(({
      name,
      label,
      provider,
      folder,
      reading,
    }) => {
      const runway = reading?.effective?.runway
      const left = reading?.effective?.effectivePercentRemaining
      const waits = Date.parse(reading?.retryAfter ?? '') > Date.now()

      return {
        name,
        label,
        provider,
        folder,
        state: reading === undefined ? 'not read'
          : reading.auth === 'signed-out' ? 'signed-out' : reading.failed ? 'unreadable' : reading.auth,
        signIn: signInFor({
          account: {
            provider,
            folder,
          },
        }),
        ...(reading?.plan ? { plan: reading.plan } : {}),
        ...(left === undefined ? {} : { left }),
        windows: reading?.windows ?? [],
        ...(runway?.status === 'projected_exhaustion' && runway.projectedExhaustedAt ? { runsOutAt: runway.projectedExhaustedAt } : {}),
        ...(reading ? { readAt: new Date(reading.readAt).toISOString() } : {}),
        ...(waits ? { nextReadAt: reading?.retryAfter } : {}),
      }
    }),
    ...(input.period ? { spent: spentUsage({ period: input.period }) } : {}),
  }),
  hints: () => ['Run `othrys dispatch` to see which model and account each level would start on'],
})
