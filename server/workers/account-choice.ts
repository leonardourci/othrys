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

  const main = [
    prefer,
    effective.dispatch.main,
  ].find(name => ours({ name }))

  if (main) {
    return main
  }

  const {
    order,
    choose,
  } = harnessOrder({
    effective,
    harness,
  })

  if (choose) {
    throw unnamedAccountError({
      harness,
      choose,
    })
  }

  return order.find(name => ours({ name }))
}

// The accounts a harness runs on when none is named: its worker order; with no order, its only registered account; several with no order must be named.
export function harnessOrder({
  effective,
  harness,
  project,
}: {
  effective: EffectiveDispatch
  harness: Harness
  project?: string
}): {
  order: string[]
  choose?: string[]
} {
  const configured = project ? effective.dispatch.projects[project]?.[harness] : undefined
  const order = configured?.length ? configured : effective.dispatch.workers[harness]

  if (order?.length) {
    return { order }
  }

  const registered = Object.keys(effective.accounts)
    .filter(name => effective.accounts[name]?.provider === harness)

  return registered.length > 1 ? {
    order: [],
    choose: registered,
  } : { order: registered }
}

export const unnamedAccountProblem = ({
  harness,
  choose,
}: {
  harness: Harness
  choose: string[]
}) => `${harness} has no worker order and several accounts (${choose.join(', ')}); name one`

export const unnamedAccountError = ({
  harness,
  choose,
}: {
  harness: Harness
  choose: string[]
}) => new TitanError({
  code: 'NO_ACCOUNTS',
  message: unnamedAccountProblem({
    harness,
    choose,
  }),
  help: [`Add --account ${choose[0]}, or list the accounts in order in dispatch.workers.${harness} in settings.json`],
})

export function accountFor({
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

  return {
    name,
    account: name ? effective.accounts[name] : undefined,
  }
}
