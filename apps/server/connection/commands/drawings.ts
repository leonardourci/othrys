import { followingDrawingNotes } from '#drawings/following-notes.ts'
import { localToken } from '#app/server-state.ts'
import { drawingAddress } from '#drawings/files.ts'
import { seeDrawing } from '#drawings/see.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { TitanState } from '#store/model.ts'
import type { CommandRequest } from './dispatch.ts'

export async function drawingsCommand({
  ws,
  id,
  args,
  send,
  state,
  titanId,
}: Omit<CommandRequest, 'fail'> & {
  state: TitanState
  titanId: string
}): Promise<void> {
  const [
    action,
    ref,
    name,
    number,
  ] = args
  const listing = action === 'addresses' && args.length === 2
  const seeing = action === 'seen' && args.length === 4
  const context = action === 'context' && args.length === 4

  if (!ref || (!listing && !seeing && !context)) {
    throw new TitanError({
      message: 'drawings expects addresses <task>, or seen/context <task> <name> <version>',
      code: 'VALIDATION_ERROR',
    })
  }

  if (seeing) {
    await seeDrawing({
      titanId,
      task: ref,
      name: name!,
      number: Number(number),
    })
    send({
      ws,
      message: {
        type: 'receipt',
        id,
      },
    })

    return
  }

  const card = findCard({
    state,
    ref,
  })

  if (context) {
    send({
      ws,
      message: {
        type: 'receipt',
        id,
        notes: followingDrawingNotes({
          titanId,
          task: card.id,
          name: name!,
          number: Number(number),
          state,
        }),
      },
    })

    return
  }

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
