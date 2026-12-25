import { countDocuments, documentTitle, listDocuments } from '#documents/list.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export async function documentsCommand({
  ws,
  id,
  args,
  send,
  titanId,
}: Omit<CommandRequest, 'fail'> & { titanId: string }) {
  const [
    action,
    polis,
    after,
  ] = args
  const counting = action === 'count' && args.length === 1
  const listing = action === 'list' && args.length === 3

  if (action === 'title' && args.length === 2) {
    send({
      ws,
      message: {
        type: 'receipt',
        id,
        title: documentTitle({
          file: args[1]!,
          titanId,
        }),
      },
    })

    return
  }

  const offset = Number(after)
  const validOffset = Number.isInteger(offset) && offset >= 0

  if (counting) {
    send({
      ws,
      message: {
        type: 'receipt',
        id,
        counts: await countDocuments(),
      },
    })

    return
  }

  if (!listing || !validOffset || polis === undefined) {
    throw new TitanError({
      message: 'documents expects count, title <file>, or list <polis> <how many it already has>',
      code: 'VALIDATION_ERROR',
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      ...await listDocuments({
        polis,
        after: offset,
      }),
    },
  })
}
