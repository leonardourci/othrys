import { installedAgents, rememberSignIn } from './agents-here.ts'
import { nativeAccounts, onTemplate } from './dispatch-config.ts'
import { loginStatus } from './login-status.ts'
import { accountsChanged } from './usage.service.ts'

export async function readFirstSignIns(): Promise<void> {
  if (!onTemplate()) {
    return
  }

  const installed = installedAgents()
  const accounts = Object.values(nativeAccounts())
    .filter(({ provider }) => installed.includes(provider))

  await Promise.all(accounts.map(async account => rememberSignIn({
    harness: account.provider,
    isSignedOut: await loginStatus({ account }) === 'signed-out',
  })))
  accountsChanged()
}
