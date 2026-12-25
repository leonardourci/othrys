import type { ServerResponse } from 'node:http'
import { reply } from '#core/server-http.ts'
import { othrysHome } from '#store/storage.ts'
import { opensDrawing, readDrawing, type DrawingPlace } from './files.ts'

// An agent wrote the page: it runs its own scripts, without an origin, a network or a way into Othrys.
const LOCKED_IN = [
  'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ')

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

  res.writeHead(
    200,
    {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': LOCKED_IN,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  ).end(html)
}
