import { harnessAccounts, runsAs, runsOwnLogin } from '#accounts/account-choice.ts'
import type { Candidate, EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { DEFAULT_HARNESS, harnessOf } from '#agents/providers.ts'
import { waitingCardInput, type AgentConfig, type CardWorkerInput } from '#workers/model.ts'
import type { Card } from '#tasks/model.ts'
import { allowsAccount } from './allowed-account.ts'
import type { TitanIdentity } from './model.ts'

const sameProgram = ({
  left,
  right,
}: {
  left?: Candidate
  right: Candidate
}): boolean => left?.harness === right.harness
  && (left.harness !== 'agent' || !right.account || left.account === right.account)

export function withPick({
  present,
  pick,
}: {
  present?: Candidate
  pick: Candidate
}): Candidate {
  const named = Object.fromEntries(Object.entries(pick)
    .filter(([
      , value,
    ]) => value !== undefined)) as unknown as Candidate

  return sameProgram({
    left: present,
    right: pick,
  }) ? {
      ...present,
      ...named,
    } : named
}

function onAllowedAccount({
  agent,
  oneOff,
  effective,
}: {
  agent: Candidate
  oneOff: boolean
  effective: EffectiveDispatch
}): Candidate {
  const {
    account,
    harness,
  } = agent

  if (effective.limit?.settingsUnreadSinceStart) {
    return agent
  }

  const allowed = account !== undefined && (oneOff || allowsAccount({
    limit: effective.limit,
    account,
  }))

  if (allowed && runsAs({
    effective,
    harness,
    account,
  })) {
    return agent
  }

  const [sameHarness] = harnessAccounts({
    effective,
    harness,
  })

  if (sameHarness || runsOwnLogin({
    effective,
    harness,
  })) {
    const anotherProgram = harness === 'agent' && account !== undefined

    return {
      ...(anotherProgram ? { harness } : agent),
      account: sameHarness,
    }
  }

  const left = effective.limit?.accounts?.find(name => effective.accounts[name])

  return left ? {
    harness: effective.accounts[left]!.provider,
    account: left,
  } : {
    ...agent,
    account: undefined,
  }
}

export function agentToRun({
  titan,
  used,
  effective,
}: {
  titan?: Pick<TitanIdentity, 'agent' | 'oneOffs'>
  used?: AgentConfig
  effective: EffectiveDispatch
}): Candidate {
  const { dispatch } = effective
  const picked = titan?.agent
  const wanted = picked ?? dispatch.rules?.titan?.candidates[0] ?? dispatch.default?.[0]
    ?? { harness: used?.harness ?? DEFAULT_HARNESS }
  const agent = onAllowedAccount({
    agent: wanted,
    oneOff: picked?.account !== undefined && titan?.oneOffs?.includes(picked.account) === true,
    effective,
  })

  return used && sameProgram({
    left: used,
    right: agent,
  }) ? {
      ...agent,
      model: agent.model ?? used.model,
      effort: agent.effort ?? used.effort,
    } : agent
}

export const accountLeftText = ({
  who,
  account,
  left,
}: {
  who: string
  account: string
  left: string
}) => `${who} goes on with ${account}, because ${left} was taken off its accounts`

export function inputAgent({
  card,
  worker,
  effective,
}: {
  card: Card
  worker: CardWorkerInput
  effective: EffectiveDispatch
}): AgentConfig {
  const { account } = worker.agent
  const working = (card.sessionActivity ?? card.activity) === 'working'
  const joinsTurn = working && account === card.agent?.account

  return account === undefined || joinsTurn ? worker.agent : onAllowedAccount({
    agent: worker.agent,
    oneOff: worker.once === true,
    effective,
  })
}

function attachedWorker({
  card,
  effective,
}: {
  card: Card
  effective: EffectiveDispatch
}): CardWorkerInput | undefined {
  if (!card.agent) {
    return undefined
  }

  const record = card.launch?.record
  const worker = {
    agent: {
      harness: harnessOf({ provider: card.agent.provider }),
      account: card.agent.account,
      model: card.settings?.model,
      effort: card.settings?.effort,
    },
    once: record === undefined || 'polis' in record || record.once === true,
  }

  return {
    ...worker,
    agent: inputAgent({
      card,
      worker,
      effective,
    }),
  }
}

export function accountTakenFrom({
  card,
  effective,
}: {
  card: Card
  effective: EffectiveDispatch
}): string | undefined {
  const account = card.agent?.account
  const allowed = attachedWorker({
    card,
    effective,
  })?.agent.account

  return account === allowed ? undefined : account
}

export function nextWorker({
  card,
  effective,
}: {
  card: Card
  effective: EffectiveDispatch
}): CardWorkerInput | undefined {
  const waiting = card.replies?.find(reply => waitingCardInput({ reply }))?.worker

  return waiting ? {
    agent: inputAgent({
      card,
      worker: waiting,
      effective,
    }),
    once: waiting.once,
  } : attachedWorker({
    card,
    effective,
  })
}
