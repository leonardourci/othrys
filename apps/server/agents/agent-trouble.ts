import { findProgram } from '#app/find-program.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { signInFor } from '#accounts/login-command.ts'
import { PROVIDERS, type Harness } from './providers.ts'

const COULD_NOT_START = /native binary not found|\bENOENT\b/
const SIGNED_OUT = /not logged in|401 unauthorized|run \/login|sign in again/i
const PI_LOGIN = /pi auth login ([\w-]+)/

export function agentTrouble({
  harness,
  error,
  account: name,
}: {
  harness: Harness
  error: string
  account?: string
}): {
  code: string
  advice: string
} | undefined {
  const definition = PROVIDERS[harness]
  const page = 'install' in definition ? definition.install : undefined
  const program = 'command' in definition ? definition.command : undefined
  const isMissing = page && program && COULD_NOT_START.test(error) && !findProgram({
    command: program,
  })

  if (isMissing) {
    return {
      code: 'AGENT_NOT_INSTALLED',
      advice: `${definition.name} is not installed on this computer. Install it from ${page}`,
    }
  }

  const account = name && SIGNED_OUT.test(error) ? effectiveDispatch().accounts[name] : undefined
  const command = account && signInFor({ account })

  if (!name || !account || !command) {
    return undefined
  }

  const label = accountLabel({
    name,
    account,
  })
  const signIn = command.replace(
    '<provider>',
    PI_LOGIN.exec(error)?.[1] ?? '<provider>',
  )

  return {
    code: 'AUTH_REQUIRED',
    advice: `${label} is signed out. Run \`${signIn}\` in a terminal`,
  }
}
