import { countDocuments, documentTitle, listDocuments } from '#documents/list.ts'
import { documentPage } from '#documents/page.ts'
import { localToken } from '#core/server-state.ts'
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
    query,
  ] = args
  const counting = action === 'count' && args.length === 1
  const listing = action === 'list' && (args.length === 3 || args.length === 4)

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

  const packed = args.length === 3 && args[2] === 'packed'
  const opening = action === 'page' && (args.length === 2 || packed)

  if (opening) {
    send({
      ws,
      message: {
        type: 'receipt',
        id,
        ...await documentPage({
          token: localToken(),
          file: args[1]!,
          titanId,
          packed,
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
      message: 'documents expects count, title <file>, page <file> [packed], or list <polis> <how many it already has> [words to search for]',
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
