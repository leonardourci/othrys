import { countDocuments, listDocuments } from '#documents/list.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export function documentsCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    action,
    polis,
    after,
  ] = args
  const counting = action === 'count' && args.length === 1
  const listing = action === 'list' && args.length === 3

  if (!counting && !listing) {
    throw new TitanError({
      message: 'documents expects count, or list <polis> <how many it already has>',
      code: 'VALIDATION_ERROR',
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      ...counting ? { counts: countDocuments() } : listDocuments({
        polis: polis!,
        after: Number(after),
      }),
    },
  })
}
