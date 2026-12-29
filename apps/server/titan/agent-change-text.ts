import { accountLabel } from '#accounts/account-choice.ts'
import type { Account } from '#accounts/dispatch-config.ts'
import { PROVIDERS } from '#agents/providers.ts'
import type { AgentConfig } from '#workers/model.ts'

const describe = ({
  agent,
  accounts,
}: {
  agent: AgentConfig
  accounts: Record<string, Account>
}) => [
  PROVIDERS[agent.harness].name,
  agent.account ? accountLabel({
    name: agent.account,
    account: accounts[agent.account],
  }) : 'default account',
  agent.model ?? 'default model',
  agent.effort ?? 'default',
]

const EFFORT = 3

// The chat's line for a message that runs with another agent, account, model or effort than the one before it.
export function agentChangeText({
  before,
  after,
  accounts,
}: {
  before: AgentConfig
  after: AgentConfig
  accounts: Record<string, Account>
}): string | undefined {
  const old = describe({
    agent: before,
    accounts,
  })
  const changes = describe({
    agent: after,
    accounts,
  }).flatMap((
    value,
    index,
  ) => value === old[index] ? [] : [`${index === EFFORT ? 'effort ' : ''}${old[index]} → ${value}`])

  return changes.join(' · ').replace(
    /^effort/,
    'Effort',
  ) || undefined
}
