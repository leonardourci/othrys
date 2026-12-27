import { PROVIDERS } from '#agents/providers.ts'
import { catalogDefinition } from '#agents/catalog.ts'
import { basename } from 'node:path'
import { readSettings } from '#settings/store.ts'
import { isDefaultLogin, loginVariable, type Account } from './dispatch-config.ts'

const SHELL_SAFE = /^[\w@%+=:,./-]+$/

export const shellWord = ({ text }: { text: string }) => SHELL_SAFE.test(text) ? text : `'${text.replaceAll(
  '\'',
  '\'\\\'\'',
)}'`

export function signInFor({
  account,
  modelProvider,
}: {
  account: Account
  modelProvider?: string
}): string | undefined {
  if (account.provider === 'agent') {
    const agent = readSettings().settings.agents[basename(account.folder)]

    return agent && catalogDefinition({ agent })?.signInCommand
  }

  const login = PROVIDERS[account.provider].login

  if (!('command' in login)) {
    return undefined
  }

  const command = modelProvider === undefined ? login.command : login.command.replace(
    '<provider>',
    shellWord({ text: modelProvider }),
  )

  return commandForAccount({
    account,
    command,
  })
}

function commandForAccount({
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
