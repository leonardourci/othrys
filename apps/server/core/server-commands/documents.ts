import { countDocuments, listDocuments } from '#documents/list.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export async function documentsCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    action,
    polis,
    after,
    query,
  ] = args
  const counting = action === 'count' && args.length === 1
  const listing = action === 'list' && (args.length === 3 || args.length === 4)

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
      message: 'documents expects count, or list <polis> <how many it already has> [words to search for]',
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
        query,
      }),
    },
  })
}
