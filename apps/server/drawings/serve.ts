import type { ServerResponse } from 'node:http'
import { reply } from '#connection/server-http.ts'
import { othrysHome } from '#store/storage.ts'
import { IN_THE_PAGE } from './frame.ts'
import { opensDrawing, readDrawing, type DrawingPlace } from './files.ts'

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
  res.write(html)
  res.end(IN_THE_PAGE)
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
