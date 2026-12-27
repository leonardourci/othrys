import { findProgram } from '#app/find-program.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { signInFor } from '#accounts/login-command.ts'
import { PROVIDERS, type Harness } from './providers.ts'
import { catalogDefinition } from './catalog.ts'
import type { CommandAgent } from './provider.ts'

const COULD_NOT_START = /native binary not found|\bENOENT\b/
const SIGNED_OUT = /authentication required|not logged in|401 unauthorized|run \/login|sign in again/i
const PI_LOGIN = /pi auth login ([\w-]+)/

export function agentTrouble({
  harness,
  error,
  account: name,
  commandAgent,
}: {
  harness: Harness
  error: string
  account?: string
  commandAgent?: CommandAgent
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

  if (!SIGNED_OUT.test(error)) {
    return undefined
  }

  const account = name ? effectiveDispatch().accounts[name] : undefined
  const configured = commandAgent && catalogDefinition({ agent: commandAgent })
  const command = account ? signInFor({
    account,
    modelProvider: PI_LOGIN.exec(error)?.[1],
  }) : configured?.signInCommand
  const label = name && account ? accountLabel({
    name,
    account,
  }) : commandAgent?.label

  if (!label || !command) {
    return undefined
  }

  return {
    code: 'AUTH_REQUIRED',
    advice: `${label} is signed out. Run \`${command}\` in a terminal`,
  }
}
