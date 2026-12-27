import { checkConfiguration, readConfiguration } from '#deslop/configuration.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export async function deslopConfigurationCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    action,
    name,
    scope,
    text,
  ] = args
  const reads = action === 'read' && args.length === 2
  const checks = action === 'check' && args.length === 4 && (scope === 'project' || scope === 'person')

  if (!name || (!reads && !checks)) {
    throw new TitanError({
      message: 'deslop-configuration expects read <project>, or check <project> <project|person> <text>',
      code: 'VALIDATION_ERROR',
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      configuration: checks ? await checkConfiguration({
        name,
        scope,
        text: text!,
      }) : await readConfiguration({ name }),
    },
  })
}
