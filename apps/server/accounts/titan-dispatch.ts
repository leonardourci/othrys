import type { TitanState } from '#store/model.ts'
import { allowsAccount, onlyAccountOf, outsideTitan, titanLimit, type TitanLimit } from '#titan/limit.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { AgentRef } from '#workers/model.ts'
import { DEFAULT_TITAN } from '#store/home-migration.ts'
import { harnessAccount } from './account-choice.ts'
import { roomPerAgent, tightestRoom } from './account-room.ts'
import { effectiveDispatch, loginFolder, onTemplate, type Account, type Candidate, type EffectiveDispatch, type Harness, type TitanDispatch } from './dispatch-config.ts'
import { fallbackAccount, HARNESSES, harnessOf } from '#agents/providers.ts'
import { keptReading } from './quota-store.ts'

function byRoom({
  names,
  accounts,
  limit,
}: {
  names: string[]
  accounts: Record<string, Account>
  limit: TitanLimit
}): string[] {
  const rooms = new Map(names.map(name => {
    const account = accounts[name]!
    const kept = keptReading({
      account: name,
      folder: loginFolder({ account }),
      provider: account.provider,
    })

    return [
      name,
      roomPerAgent({
        room: kept && tightestRoom({
          scopes: [kept.effective],
          windows: kept.windows,
        }),
        agents: 0,
        keepsRoom: onlyAccountOf({
          limit,
          account: name,
        }) !== undefined,
      }),
    ]
  }))

  return names.toSorted((
    left,
    right,
  ) => (rooms.get(right) ?? -Infinity) - (rooms.get(left) ?? -Infinity) || 0)
}

export function limitedDispatch({
  limit,
  running,
}: {
  limit: TitanLimit
  running?: string
}): EffectiveDispatch {
  const effective = effectiveDispatch()
  const {
    accounts,
    dispatch,
  } = effective
  const listed = limit.accounts ?? [
    ...Object.keys(accounts),
    ...HARNESSES.map(provider => fallbackAccount({ provider })),
  ]
  const unregistered = listed.filter(name => !accounts[name])

  const ordered = HARNESSES.flatMap(harness => {
    const names = listed.filter(name => accounts[name]?.provider === harness)
    const settled = [
      running,
      running === undefined ? dispatch.main : undefined,
    ].find(name => name !== undefined && names.includes(name))

    if (settled === undefined) {
      return names.length > 1 ? byRoom({
        names,
        accounts,
        limit,
      }) : names
    }

    return [
      settled,
      ...names.filter(name => name !== settled),
    ]
  })

  return {
    ...effective,
    limit: {
      ...limit,
      accounts: [
        ...ordered,
        ...unregistered,
      ],
    },
  }
}

export function defaultsWithRunningAgentFirstUntilSaved({
  dispatch,
  running,
}: {
  dispatch: TitanDispatch
  running?: Pick<AgentRef, 'provider' | 'account'>
}): Candidate[] {
  const defaults = dispatch.default ?? []

  if (!running || !onTemplate()) {
    return defaults
  }

  const runningHarness = harnessOf({ provider: running.provider })
  const isRunning = ({
    harness,
    account,
  }: Candidate) => harness === runningHarness && (!account || account === running.account)

  return defaults.toSorted((
    left,
    right,
  ) => Number(isRunning(right)) - Number(isRunning(left)))
}

export function titanDispatch({
  state,
}: {
  state: Pick<TitanState, 'cards' | 'config'>
}): EffectiveDispatch {
  const agent = state.cards[TITAN_CARD]?.agent
  const effective = limitedDispatch({
    limit: titanLimit({ titanId: state.config?.id ?? DEFAULT_TITAN }),
    running: agent?.account,
  })

  if (!agent || !effective.dispatch.default) {
    return effective
  }

  return {
    ...effective,
    dispatch: {
      ...effective.dispatch,
      default: defaultsWithRunningAgentFirstUntilSaved({
        dispatch: effective.dispatch,
        running: agent,
      }),
    },
  }
}

export const runsOwnLogin = ({
  effective,
  harness,
}: {
  effective: EffectiveDispatch
  harness: Harness
}): boolean => !Object.values(effective.accounts).some(account => account.provider === harness)
  && allowsAccount({
    limit: effective.limit,
    account: fallbackAccount({ provider: harness }),
  })

export function requireAccount({
  effective,
  harness,
  prefer,
}: {
  effective: EffectiveDispatch
  harness: Harness
  prefer?: string
}): {
  name: string | undefined
  account: Account | undefined
} {
  const name = harnessAccount({
    effective,
    harness,
    prefer,
  })
  const { limit } = effective
  const ownLogin = runsOwnLogin({
    effective,
    harness,
  })

  if (name === undefined && limit && !ownLogin) {
    throw outsideTitan({
      limit,
      what: `every ${harness} account`,
    })
  }

  return {
    name,
    account: name ? effective.accounts[name] : undefined,
  }
}
