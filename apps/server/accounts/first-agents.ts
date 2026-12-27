import { agentsHere, installedAgents, rememberSignIn } from './agents-here.ts'
import { onTemplate, templateAccounts, type Harness } from './dispatch-config.ts'
import { loginStatus } from './login-status.ts'
import { accountsChanged } from './usage.service.ts'

// Reads which of this computer's agents are signed out. A fresh installation starts with one that is signed in.
export async function readFirstSignIns(): Promise<Harness[]> {
  const installed = installedAgents()
  const before = agentsHere().join()
  const accounts = Object.values(templateAccounts().accounts)
    .filter(({ provider }) => installed.includes(provider))
  const read = await Promise.all(accounts.map(async account => ({
    harness: account.provider,
    isSignedOut: await loginStatus({ account }) === 'signed-out',
  })))
  read.forEach(rememberSignIn)

  if (onTemplate() && agentsHere().join() !== before) {
    accountsChanged()
  }

  return read.filter(({ isSignedOut }) => isSignedOut).map(({ harness }) => harness)
}
