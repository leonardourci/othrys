import { isDefaultLogin, loginVariable, type Account, type Harness } from './dispatch-config.ts'

// Pi signs in per model provider, so its command keeps a placeholder for one.
const SIGN_IN: Partial<Record<Harness, string>> = {
  claude: 'claude auth login',
  codex: 'codex login',
  pi: 'pi auth login <provider>',
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/

const shellWord = ({ text }: { text: string }) => SHELL_SAFE.test(text) ? text : `'${text.replaceAll(
  '\'',
  '\'\\\'\'',
)}'`

// The command that signs an account in. The default login takes the bare command, as accountEnvironment
// starts it without the folder variable; another folder names it, a leading ~/ unquoted so the shell expands it.
export function signInFor({ account }: { account: Account }): string | undefined {
  const command = SIGN_IN[account.provider]

  if (!command || isDefaultLogin({ account })) {
    return command
  }

  const { folder } = account
  const path = folder.startsWith('~/') ? `~/${shellWord({ text: folder.slice(2) })}` : shellWord({ text: folder })

  return `${loginVariable({ provider: account.provider })}=${path} ${command}`
}
