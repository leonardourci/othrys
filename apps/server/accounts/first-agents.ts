import { installedAgents, rememberSignIn } from './agents-here.ts'
import { onTemplate, templateAccounts } from './dispatch-config.ts'
import { loginStatus } from './login-status.ts'
import { accountsChanged } from './usage.service.ts'

// A fresh installation starts with an agent that is signed in, so it reads the sign-ins before the owner's first message.
export async function readFirstSignIns(): Promise<void> {
  if (!onTemplate()) {
    return
  }

  const installed = installedAgents()
  const accounts = Object.values(templateAccounts().accounts)
    .filter(({ provider }) => installed.includes(provider))

  await Promise.all(accounts.map(async account => rememberSignIn({
    harness: account.provider,
    isSignedOut: await loginStatus({ account }) === 'signed-out',
  })))
  accountsChanged()
}
