import { definedCommand } from '#cli/commands/index.ts'
import { TitanError } from '#store/errors.ts'
import { integrationsCommand } from '#setup/integrations-cli.ts'
import { followUpSteering } from '#messages/inbox-follow-up.ts'
import { agent } from '#agents/agent-cli.ts'
import { reply } from '#messages/reply-cli.ts'
import { browserCommand } from '#app/server-browser.ts'
import { commands, CLI_COMMANDS } from './server-transport.ts'
import { runForClient } from '#cli/request-context.ts'

// What a page command answered: its result, or its error as the page shows it.
export type PageAnswer = {
  failed: boolean
  stdout: string
}

const handlerOf = ({ name }: { name: string }) => {
  if (name === 'inbox-follow') {
    // eslint-disable-next-line othrys/object-params -- the same shape as the CLI commands beside it.
    return async (args: string[]) => {
      await followUpSteering({ titanId: args[0]! })

      return {}
    }
  }

  if (name === 'agent' || name === 'reply') {
    return name === 'agent' ? agent : reply
  }

  if (!(CLI_COMMANDS as readonly string[]).includes(name)) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: 'Unknown browser command',
    })
  }

  return name === 'integrations'
    ? integrationsCommand
    : commands[name as Exclude<(typeof CLI_COMMANDS)[number], 'notify' | 'agents' | 'integrations' | 'pause' | 'resume' | 'usage' | 'check-upgrade' | 'polis' | 'deslop' | 'machines' | 'machine'>]
}

export async function runPageCommand({ argv }: { argv: string[] }): Promise<PageAnswer> {
  const [
    name = '',
    ...args
  ] = argv

  try {
    const defined = (CLI_COMMANDS as readonly string[]).includes(name)
      ? definedCommand({ name }) : undefined
    const result = await runForClient({
      identity: {},
      cwd: process.cwd(),
      run: () => browserCommand.run(
        true,
        () => defined ? defined.execute({ args }) : handlerOf({ name })(args),
      ),
    })

    return {
      failed: false,
      stdout: JSON.stringify(result),
    }
  } catch (error) {
    // A reply that failed unexpectedly may or may not have reached its agent; the page says so instead of a reason.
    if (!(error instanceof TitanError) && [
      'agent',
      'reply',
      'inbox-follow',
    ].includes(name)) {
      return {
        failed: true,
        stdout: '',
      }
    }

    let code = 'UNKNOWN'
    let help: string[] | undefined

    if (error instanceof TitanError) {
      code = error.code
      help = error.help
    }

    return {
      failed: true,
      stdout: JSON.stringify({
        error: {
          message: error instanceof Error ? error.message : String(error),
          code,
          help,
        },
      }),
    }
  }
}
