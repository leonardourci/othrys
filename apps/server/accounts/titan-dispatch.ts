import type { TitanState } from '#store/model.ts'
import { inPolis, onlyAccountOf, outsidePolis, polisFor, type PolisLimit } from '#poleis/poleis.service.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { AgentRef } from '#workers/model.ts'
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
  limit: PolisLimit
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

export function polisDispatch({
  limit,
  running,
}: {
  limit: PolisLimit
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
    polis: {
      ...limit,
      accounts: [
        ...ordered,
        ...unregistered,
      ],
    },
  }
}

// The saved order is the owner's choice. Until there is one, a Titan stays with the agent it already runs on.
export function defaultsOf({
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
  const effective = polisDispatch({
    limit: polisFor({ titanId: state.config?.id }),
    running: agent?.account,
  })

  if (!agent || !effective.dispatch.default) {
    return effective
  }

  return {
    ...effective,
    dispatch: {
      ...effective.dispatch,
      default: defaultsOf({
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
  && inPolis({
    limit: effective.polis,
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
  const { polis } = effective
  const ownLogin = runsOwnLogin({
    effective,
    harness,
  })

  if (name === undefined && polis && !ownLogin) {
    throw outsidePolis({
      limit: polis,
      what: `every ${harness} account`,
    })
  }

  return {
    name,
    account: name ? effective.accounts[name] : undefined,
  }
}
