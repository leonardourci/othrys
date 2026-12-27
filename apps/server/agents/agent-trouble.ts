import { findProgram } from '#app/find-program.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { signInFor } from '#accounts/login-command.ts'
import { PROVIDERS, type Harness } from './providers.ts'

const COULD_NOT_START = /native binary not found|\bENOENT\b/
const SIGNED_OUT = /not logged in|401 unauthorized/i

export function agentTrouble({
  harness,
  error,
  account: name,
}: {
  harness: Harness
  error: string
  account?: string
}): string | undefined {
  const definition = PROVIDERS[harness]
  const page = 'install' in definition ? definition.install : undefined
  const isMissing = page && COULD_NOT_START.test(error) && !findProgram({ command: harness })

  if (isMissing) {
    return `${PROVIDERS[harness].name} is not installed on this computer. Install it from ${page}`
  }

  const account = name && SIGNED_OUT.test(error) ? effectiveDispatch().accounts[name] : undefined
  const command = account && signInFor({ account })

  if (!name || !account || !command) {
    return undefined
  }

  return `${accountLabel({
    name,
    account,
  })} is signed out. Run \`${command}\` in a terminal`
}
