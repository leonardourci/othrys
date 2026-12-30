import { allowsAccount } from '#titan/allowed-account.ts'
import { TitanError } from '#store/errors.ts'
import type { Account, EffectiveDispatch, Harness } from './dispatch-config.ts'
import { fallbackAccount } from '#agents/providers.ts'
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

export const shortModel = ({ model }: { model?: string }) => model?.replace(
  /^claude-/,
  '',
) ?? 'default model'

export function harnessAccount({
  effective,
  harness,
  prefer,
}: {
  effective: EffectiveDispatch
  harness: Harness
  prefer?: string
}): string | undefined {
  if (prefer && !runsAs({
    effective,
    harness,
    account: prefer,
  })) {
    throw new TitanError({
      code: 'NO_ACCOUNTS',
      message: `account ${prefer} is not registered for ${harness}`,
    })
  }

  if (prefer) {
    return effective.accounts[prefer] && prefer
  }

  return harnessAccounts({
    effective,
    harness,
  })[0]
}

export function runsAs({
  effective,
  harness,
  account,
}: {
  effective: EffectiveDispatch
  harness: Harness
  account: string
}): boolean {
  const hasAccounts = Object.values(effective.accounts)
    .some(({ provider }) => provider === harness)

  return hasAccounts ? effective.accounts[account]?.provider === harness
    : account === fallbackAccount({ provider: harness })
}

export function runsOwnLogin({
  effective,
  harness,
}: {
  effective: EffectiveDispatch
  harness: Harness
}): boolean {
  const account = fallbackAccount({ provider: harness })

  return runsAs({
    effective,
    harness,
    account,
  }) && allowsAccount({
    limit: effective.limit,
    account,
  })
}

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
    limit,
  } = effective
  const listed = limit?.accounts ?? Object.keys(accounts)
    .toSorted((
      left,
      right,
    ) => Number(right === dispatch.main) - Number(left === dispatch.main))

  return listed.filter(name => accounts[name]?.provider === harness)
}
