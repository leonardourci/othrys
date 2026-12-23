import type { TitanState } from '#core/model.ts'
import { inPolis, outsidePolis, polisFor, type PolisLimit } from '#poleis/poleis.service.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { harnessAccount } from './account-choice.ts'
import { effectiveDispatch, loginFolder, type Account, type EffectiveDispatch, type Harness } from './dispatch-config.ts'
import { spendPriority } from './quota-order.ts'
import { fallbackAccount, HARNESSES } from './providers.ts'
import { keptReading } from './quota-store.ts'

function byQuota({
  names,
  accounts,
}: {
  names: string[]
  accounts: Record<string, Account>
}): string[] {
  const priorities = new Map(names.map(name => {
    const account = accounts[name]!
    const kept = keptReading({
      account: name,
      folder: loginFolder({ account }),
      provider: account.provider,
    })

    return [
      name,
      kept && spendPriority({ row: kept.effective }),
    ]
  }))

  return names.toSorted((
    left,
    right,
  ) => (priorities.get(right) ?? -Infinity) - (priorities.get(left) ?? -Infinity) || 0)
}

// The accounts of a polis, first the one an agent already runs on, then the main account, then the most quota to spare.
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
    const ofHarness = ({ names }: { names: string[] }) => names
      .filter(name => accounts[name]?.provider === harness)
    const inOrder = ofHarness({ names: listed })
    const names = inOrder.length ? inOrder : ofHarness({ names: limit.nameable ?? [] })
    const settled = [
      running,
      dispatch.main,
    ].find(name => name !== undefined && names.includes(name))

    if (settled === undefined) {
      return names.length > 1 ? byQuota({
        names,
        accounts,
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

// What a Titan and its routine helper run on.
export const titanDispatch = ({
  state,
}: {
  state: Pick<TitanState, 'cards' | 'config'>
}): EffectiveDispatch => polisDispatch({
  limit: polisFor({ titanId: state.config?.id }),
  running: state.cards[TITAN_CARD]?.agent?.account,
})

// A harness with no registered account runs its own login, where the polis allows that.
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
