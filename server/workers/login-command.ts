import type { Harness } from './dispatch-config.ts'

// The variable each harness reads its login folder from.
export const LOGIN_VARIABLES: Record<Harness, string> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  agent: 'OTHRYS_AGENT_HOME',
  pi: 'PI_CODING_AGENT_DIR',
}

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

// The command that signs a harness in to one login folder; a leading ~/ stays unquoted so the shell expands it.
export function signInCommand({
  provider,
  folder,
}: {
  provider: Harness
  folder: string
}): string | undefined {
  const command = SIGN_IN[provider]

  if (!command) {
    return undefined
  }

  const path = folder.startsWith('~/') ? `~/${shellWord({ text: folder.slice(2) })}` : shellWord({ text: folder })

  return `${LOGIN_VARIABLES[provider]}=${path} ${command}`
}
