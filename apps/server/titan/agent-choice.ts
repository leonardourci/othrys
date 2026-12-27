import type { TitanState } from '#store/model.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { modelOption, type ModelOption } from '#agents/provider.ts'
import { polisFor } from '#poleis/poleis.service.ts'
import { harnessAccount, harnessAccounts } from '#accounts/account-choice.ts'
import { type TitanDispatch, type Candidate } from '#accounts/dispatch-config.ts'
import { defaultsOf, polisDispatch, titanDispatch } from '#accounts/titan-dispatch.ts'
import type { AgentConfig, AgentSettings } from '#workers/model.ts'
import { DEFAULT_HARNESS, HARNESSES, harnessOf } from '#agents/providers.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TITAN_CARD } from './identity.ts'
import { defaultsForTitan } from './titan-defaults.ts'

export function startsFromSummary({ state }: { state: TitanState }): boolean {
  const agent = state.cards[TITAN_CARD]?.agent

  return agent !== undefined && state.titanContext?.previousSession === sessionId({ agent })
}

// The agent that receives Titan's messages: Titan's chosen agent, its dispatch rule, the default rule, the harness Titan runs on now, then Claude.
// Until the owner saves a choice, the default is the agent this Titan already works with.
export function titanCandidate({
  state,
  dispatch,
}: {
  state: Partial<Pick<TitanState, 'config' | 'cards'>>
  dispatch: TitanDispatch
}): Candidate {
  const running = state.cards?.[TITAN_CARD]?.agent?.provider
  const harness = running ? harnessOf({ provider: running }) : DEFAULT_HARNESS

  return state.config?.titan.agent ?? dispatch.rules?.titan?.candidates[0]
    ?? defaultsOf({
      dispatch,
      running,
    })[0] ?? { harness }
}

export function newTitanAgent({ polis }: { polis?: string }): Candidate {
  const effective = polisDispatch({ limit: polisFor({ polis }) })
  const {
    harness: preferred,
    account,
    fast,
  } = titanCandidate({
    state: {},
    dispatch: effective.dispatch,
  })
  const staffed = HARNESSES.filter(name => harnessAccounts({
    effective,
    harness: name,
  }).length)
  const keepsPreferred = effective.fallback || staffed.includes(preferred)
  const harness = keepsPreferred ? preferred : staffed[0] ?? preferred
  const startingAccount = harnessAccount({
    effective,
    harness,
    prefer: harness === preferred ? account : undefined,
  })

  const registeredAccount = effective.fallback && harness !== 'agent' ? undefined : startingAccount
  const agent: Candidate = {
    harness,
    ...defaultsForTitan({
      defaults: readSettingsFile().document.global.titanDefaults,
      harness,
      account: startingAccount,
    }),
  }

  if (registeredAccount !== undefined) {
    agent.account = registeredAccount
  }

  if (fast !== undefined) {
    agent.fast = fast
  }

  return agent
}

export function withAccount({
  agent,
  state,
}: {
  agent: Candidate
  state: Pick<TitanState, 'cards' | 'config'>
}): Candidate {
  return {
    ...agent,
    account: harnessAccount({
      effective: titanDispatch({ state }),
      harness: agent.harness,
      prefer: agent.account,
    }),
  }
}

// An agent choice as session settings; its harness and account choose the session rather than configure it.
export function agentSettings({ agent }: { agent: Partial<AgentConfig> }): AgentSettings {
  return Object.fromEntries(Object.entries(agent).filter(([
    key,
    value,
  ]) => key !== 'harness' && key !== 'account' && value !== undefined)
    .map(([
      key,
      value,
    ]) => [
      key,
      String(value),
    ]))
}

export async function runsDifferently({
  previous,
  next,
  models,
}: {
  previous: AgentConfig
  next: AgentConfig
  models(): Promise<ModelOption[]>
}): Promise<boolean> {
  if (previous.harness !== next.harness || previous.account !== next.account) {
    return true
  }

  if (previous.model === next.model && previous.effort === next.effort) {
    return false
  }

  const offered = await models().catch((error: unknown) => {
    log({
      level: 'warn',
      operation: 'titan.model-catalog',
      error,
    })

    return []
  })

  const runs = ({ agent }: { agent: AgentConfig }) => {
    const option = modelOption({
      models: offered,
      model: agent.model,
    })

    return {
      model: option?.resolvedModel ?? option?.value ?? agent.model,
      effort: agent.effort ?? option?.defaultEffort,
    }
  }

  const was = runs({ agent: previous })
  const now = runs({ agent: next })

  return was.model !== now.model || was.effort !== now.effort
}
