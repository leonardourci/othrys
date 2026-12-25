import { localToken } from '#core/server-state.ts'
import { drawingAddress } from '#drawings/files.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { TitanState } from '#core/model.ts'
import type { CommandRequest } from './dispatch.ts'

export function drawingsCommand({
  ws,
  id,
  args,
  send,
  state,
  titanId,
}: Omit<CommandRequest, 'fail'> & {
  state: TitanState
  titanId: string
}): void {
  const [ref] = args

  if (!ref || args.length !== 1) {
    throw new TitanError({
      message: 'drawings expects one task',
      code: 'VALIDATION_ERROR',
    })
  }

  const card = findCard({
    state,
    ref,
  })
  const token = localToken()
  const drawings = (card.drawings ?? []).map(({
    name,
    versions,
  }) => ({
    name,
    addresses: versions.map(({ digest }) => drawingAddress({
      token,
      place: {
        titan: titanId,
        task: card.id,
        name,
        digest,
      },
    })),
  }))

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      drawings,
    },
  })
}
