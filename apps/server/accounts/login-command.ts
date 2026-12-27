import { PROVIDERS } from '#agents/providers.ts'
import { isDefaultLogin, loginVariable, type Account } from './dispatch-config.ts'

const SHELL_SAFE = /^[\w@%+=:,./-]+$/

export const shellWord = ({ text }: { text: string }) => SHELL_SAFE.test(text) ? text : `'${text.replaceAll(
  '\'',
  '\'\\\'\'',
)}'`

export function signInFor({ account }: { account: Account }): string | undefined {
  const login = PROVIDERS[account.provider].login
  const command = 'command' in login ? login.command : undefined

  return command && commandForAccount({
    account,
    command,
  })
}

export function commandForAccount({
  account,
  command,
}: {
  account: Account
  command: string
}): string {
  if (isDefaultLogin({ account })) {
    return command
  }

  const { folder } = account
  const path = folder.startsWith('~/') ? `~/${shellWord({ text: folder.slice(2) })}` : shellWord({ text: folder })

  return `${loginVariable({ provider: account.provider })}=${path} ${command}`
}
