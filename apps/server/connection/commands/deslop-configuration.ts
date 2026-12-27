import {
  checkConfiguration,
  proposeConfiguration,
  readConfiguration,
  writeConfiguration,
} from '#deslop/configuration.ts'
import { proposeSetUp } from '#deslop/set-up.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

const USE = 'deslop-configuration expects read <project>, set-up <project>, check <project> <project|person> <text>, propose <project> <text> <hash>, or write <project> <machine|person> <text> <hash>'

async function answerTo({
  id,
  args,
}: {
  id: string
  args: string[]
}) {
  const [
    action,
    name = '',
    ...values
  ] = args
  const [
    first = '',
    second = '',
    third = '',
  ] = values

  if (action === 'read' && values.length === 0) {
    return { configuration: await readConfiguration({ name }) }
  }

  if (action === 'set-up' && values.length === 0) {
    return { proposal: await proposeSetUp({ name }) }
  }

  if (action === 'check' && values.length === 2 && (first === 'project' || first === 'person')) {
    return {
      check: await checkConfiguration({
        name,
        scope: first,
        text: second,
      }),
    }
  }

  if (action === 'propose' && values.length === 2) {
    return {
      waiting: await proposeConfiguration({
        name,
        text: first,
        before: second,
        meta: {
          actor: 'owner',
          at: new Date().toISOString(),
          id,
        },
      }),
    }
  }

  if (action === 'write' && values.length === 3 && (first === 'machine' || first === 'person')) {
    await writeConfiguration({
      name,
      scope: first,
      text: second,
      before: third,
    })

    return { configuration: await readConfiguration({ name }) }
  }

  throw new TitanError({
    message: USE,
    code: 'VALIDATION_ERROR',
  })
}

export async function deslopConfigurationCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  send({
    ws,
    message: {
      type: 'receipt',
      id,
      ...await answerTo({
        id,
        args,
      }),
    },
  })
}
