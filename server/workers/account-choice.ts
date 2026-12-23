import { inPolis } from '#poleis/limit.ts'
import { TitanError } from '#store/errors.ts'
import type { Account, EffectiveDispatch, Harness } from './dispatch-config.ts'
import { fallbackAccount } from './providers.ts'
import type { DispatchDocument } from './dispatch-check.ts'

export const ACCOUNT_LABEL_MAX = 80
export const LINE_BREAK = /[\r\n\0]/

export const hasNativeAccounts = ({ accounts }: { accounts: Record<string, Account> }) =>
  Object.values(accounts).some(account => account.provider !== 'agent')

// A login home is an absolute path or one under ~/, on one line.
export function homeFolderValid({ folder }: { folder: string }): boolean {
  const rooted = folder.startsWith('/') || folder.startsWith('~/')

  return rooted && !LINE_BREAK.test(folder)
}

export function accountRegistration({
  effective,
  name,
  account,
}: {
  effective: EffectiveDispatch
  name: string
  account: Account
}): Partial<DispatchDocument> {
  const patch: Partial<DispatchDocument> = { accounts: { [name]: account } }

  if (effective.fallback) {
    patch.accounts = {
      ...effective.accounts,
      ...patch.accounts,
    }
    patch.workers = effective.dispatch.workers

    if (effective.dispatch.main) {
      patch.main = effective.dispatch.main
    }
  }

  return patch
}

export const accountLabel = ({
  name,
  account,
}: {
  name: string
  account?: Account
}) => typeof account?.label === 'string' && account.label.trim() ? account.label : name

export function harnessAccount({
  effective,
  harness,
  prefer,
}: {
  effective: EffectiveDispatch
  harness: Harness
  prefer?: string
}): string | undefined {
  const ours = ({ name }: { name?: string }) =>
    !!name && effective.accounts[name]?.provider === harness

  const implicitDefault = prefer === fallbackAccount({ provider: harness })
    && !Object.values(effective.accounts).some(account => account.provider === harness)

  if (implicitDefault) {
    return undefined
  }

  if (prefer && !ours({ name: prefer })) {
    throw new TitanError({
      code: 'NO_ACCOUNTS',
      message: `account ${prefer} is not registered for ${harness}`,
    })
  }

  const names = harnessAccounts({
    effective,
    harness,
  })

  const keepsPrefer = prefer !== undefined && inPolis({
    limit: effective.polis,
    account: prefer,
  })

  return keepsPrefer ? prefer : names[0]
}

// The accounts of the polis for a harness, or every registered one when no polis limits them.
export function harnessAccounts({
  effective,
  harness,
}: {
  effective: EffectiveDispatch
  harness: Harness
}): string[] {
  const {
    accounts,
    dispatch,
    polis,
  } = effective
  const listed = polis?.accounts ?? Object.keys(accounts)
    .toSorted((
      left,
      right,
    ) => Number(right === dispatch.main) - Number(left === dispatch.main))

  return listed.filter(name => accounts[name]?.provider === harness)
}
