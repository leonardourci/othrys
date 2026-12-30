import { accountLabel } from '#accounts/account-choice.ts'
import type { Account } from '#accounts/dispatch-config.ts'
import { fullModelName } from '#accounts/model-catalog.ts'
import { fallbackAccount } from '#agents/providers.ts'
import type { AgentConfig } from '#workers/model.ts'

export function agentText({
  agent,
  accounts,
}: {
  agent: AgentConfig
  accounts: Record<string, Account>
}): string {
  const account = agent.account ?? fallbackAccount({ provider: agent.harness })

  return [
    accountLabel({
      name: account,
      account: accounts[account],
    }),
    fullModelName({ model: agent.model }),
    agent.effort ?? 'default effort',
  ].join(' · ')
}

export function agentChangeText({
  before,
  after,
  accounts,
}: {
  before: AgentConfig
  after: AgentConfig
  accounts: Record<string, Account>
}): string | undefined {
  const [
    old,
    now,
  ] = [
    before,
    after,
  ].map(agent => agentText({
    agent,
    accounts,
  }))

  return old === now ? undefined : `${old} → ${now}`
}
