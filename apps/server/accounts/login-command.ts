import { isDefaultLogin, loginVariable, type Account, type Harness } from './dispatch-config.ts'

const SIGN_IN: Partial<Record<Harness, string>> = {
  claude: 'claude auth login',
  codex: 'codex login',
  pi: 'pi auth login <provider>',
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/

export const shellWord = ({ text }: { text: string }) => SHELL_SAFE.test(text) ? text : `'${text.replaceAll(
  '\'',
  '\'\\\'\'',
)}'`

export function signInFor({ account }: { account: Account }): string | undefined {
  const command = SIGN_IN[account.provider]

  if (!command || isDefaultLogin({ account })) {
    return command
  }

  const { folder } = account
  const path = folder.startsWith('~/') ? `~/${shellWord({ text: folder.slice(2) })}` : shellWord({ text: folder })

  return `${loginVariable({ provider: account.provider })}=${path} ${command}`
}
