import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { reply } from '#connection/server-http.ts'
import { keyFor, opensWith } from '#drawings/key.ts'
import { packPage } from '#drawings/pack.ts'
import { serveLockedIn } from '#drawings/serve.ts'
import { TitanError } from '#store/errors.ts'
import { filesBeside } from './files-beside.ts'
import { keepPage, keptPage } from './kept-pages.ts'
import { documentPath, type OpenedDocument } from './list.ts'

export const DOCUMENT_PAGE = '/document-page'

interface PageNow {
  page: string
  version: string
  html: string | Buffer
  whole: boolean
}

export interface DocumentPageAnswer {
  address: string
  whole: boolean
}

const opensOne = ({
  titanId,
  file,
}: OpenedDocument) => [
  DOCUMENT_PAGE,
  titanId,
  file,
]

function pageNow({ ...opened }: OpenedDocument): PageNow {
  const page = documentPath(opened)
  const {
    size,
    mtimeMs,
  } = statSync(page)
  const text = readFileSync(
    page,
    'utf8',
  )
  const beside = filesBeside({
    text,
    page,
  })
  const version = createHash('sha256').update(JSON.stringify([
    size,
    mtimeMs,
    beside,
  ]))
    .digest('hex')
  const kept = beside.length ? keptPage({
    page,
    version,
  }) : undefined

  return {
    page,
    version,
    html: kept ?? text,
    whole: !beside.length || kept !== undefined,
  }
}

const packing = new Map<string, Promise<void>>()

function packOnce({
  page,
  version,
}: PageNow): Promise<void> {
  const key = `${page} ${version}`
  const running = packing.get(key)

  if (running) {
    return running
  }

  const started = packPage({ page })
    .then(html => keepPage({
      page,
      version,
      html,
    }))
    .finally(() => packing.delete(key))
  packing.set(
    key,
    started,
  )

  return started
}

export async function documentPage({
  token,
  packed,
  ...opened
}: OpenedDocument & {
  token: string
  packed: boolean
}): Promise<DocumentPageAnswer> {
  const before = pageNow(opened)

  if (packed && !before.whole) {
    await packOnce(before)
  }

  const {
    version,
    whole,
  } = packed ? pageNow(opened) : before
  const query = new URLSearchParams({
    file: opened.file,
    version,
    key: keyFor({
      token,
      opens: opensOne(opened),
    }),
  })

  return {
    address: `/titan/${opened.titanId}${DOCUMENT_PAGE}?${query}`,
    whole,
  }
}

export function serveDocumentPage({
  res,
  titanId,
  token,
  search,
}: {
  res: ServerResponse
  titanId: string
  token: string
  search: string
}): void {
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
    const {
      html,
      version,
      whole,
    } = pageNow(opened)
    const neverChanges = whole && version === query.get('version')
    serveLockedIn({
      res,
      html,
      cache: neverChanges ? 'private, max-age=31536000, immutable' : 'private, no-store',
    })
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    reply({
      res,
      status: 404,
      body: {
        error: error.message,
        code: 'NOT_FOUND',
      },
    })
  }
}
