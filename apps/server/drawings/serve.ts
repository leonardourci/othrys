import type { ServerResponse } from 'node:http'
import { reply } from '#connection/server-http.ts'
import { othrysHome } from '#store/storage.ts'
import { IN_THE_PAGE } from './frame.ts'
import { opensDrawing, readDrawing, type DrawingPlace } from './files.ts'
import { doctypeOf } from './page-html.ts'

const DOCTYPE_WITHIN_BYTES = 4096

export const NO_NETWORK = [
  "default-src 'none'",
  "script-src 'unsafe-inline' data:",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

const SCRIPTS_WITHOUT_ORIGIN_OR_NETWORK = [
  'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox',
  NO_NETWORK,
  "frame-ancestors 'self'",
].join('; ')

export function serveLockedIn({
  res,
  html,
  cache,
}: {
  res: ServerResponse
  html: string | Buffer
  cache: string
}): void {
  res.writeHead(
    200,
    {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': SCRIPTS_WITHOUT_ORIGIN_OR_NETWORK,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': cache,
    },
  )
  const page = typeof html === 'string' ? Buffer.from(html) : html
  const doctype = doctypeOf({
    html: page.toString(
      'utf8',
      0,
      DOCTYPE_WITHIN_BYTES,
    ),
  })
  const start = Buffer.byteLength(doctype)
  res.write(page.subarray(
    0,
    start,
  ))
  res.write(IN_THE_PAGE)
  res.end(page.subarray(start))
}

export function serveDrawing({
  res,
  place,
  token,
  search,
}: {
  res: ServerResponse
  place: DrawingPlace
  token: string
  search: string
}): void {
  const opens = opensDrawing({
    token,
    place,
    key: new URLSearchParams(search).get('key'),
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

  const html = readDrawing({
    home: othrysHome(),
    place,
  })

  if (!html) {
    return reply({
      res,
      status: 404,
      body: {
        error: 'drawing not found',
        code: 'NOT_FOUND',
      },
    })
  }

  serveLockedIn({
    res,
    html,
    cache: 'private, max-age=31536000, immutable',
  })
}
