import type { ServerResponse } from 'node:http'
import { reply } from '#core/server-http.ts'
import { keyFor, opensWith } from '#drawings/key.ts'
import { packPage } from '#drawings/pack.ts'
import { serveLockedIn } from '#drawings/serve.ts'
import { TitanError } from '#store/errors.ts'
import { documentPath, readDocument, type OpenedDocument } from './list.ts'

export const DOCUMENT_PAGE = '/document-page'

const opensOne = ({
  titanId,
  file,
}: OpenedDocument) => [
  DOCUMENT_PAGE,
  titanId,
  file,
]

export function documentPageAddress({
  token,
  ...opened
}: OpenedDocument & { token: string }): string {
  documentPath(opened)
  const query = new URLSearchParams({
    file: opened.file,
    key: keyFor({
      token,
      opens: opensOne(opened),
    }),
  })

  return `/titan/${opened.titanId}${DOCUMENT_PAGE}?${query}`
}

async function packed({ ...opened }: OpenedDocument): Promise<string> {
  try {
    return await packPage({ page: documentPath(opened) })
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    // Without its pictures and styles the page can still be read.
    return readDocument(opened)
  }
}

export async function serveDocumentPage({
  res,
  titanId,
  token,
  search,
}: {
  res: ServerResponse
  titanId: string
  token: string
  search: string
}): Promise<void> {
  const query = new URLSearchParams(search)
  const opened = {
    titanId,
    file: query.get('file') ?? '',
  }
  const opens = opensWith({
    token,
    opens: opensOne(opened),
    key: query.get('key'),
  })

  if (!opens) {
    return reply({
      res,
      status: 401,
      body: {
        error: 'missing or wrong key',
        code: 'UNAUTHORIZED',
      },
    })
  }

  try {
    serveLockedIn({
      res,
      html: await packed(opened),
      cache: 'private, no-store',
    })
  } catch (error) {
    reply({
      res,
      status: 404,
      body: {
        error: (error as Error).message,
        code: 'NOT_FOUND',
      },
    })
  }
}
