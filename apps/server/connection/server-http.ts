import { NOTIFICATION_WORKER_PATH } from '#notifications/browser-contract.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import { join, normalize, extname } from 'node:path'
import { MAX_BODY, WEB_ROOT, MIME } from './server-transport.ts'
import { TitanError } from '#store/errors.ts'
import { writtenHomeNames, localToken, titanIdentity } from '#app/server-state.ts'
import { runningVersion } from '#cli/version.ts'

export function readBytes({
  req,
  limit,
}: {
  req: IncomingMessage
  limit: number
}): Promise<Buffer> {
  return new Promise((
    resolve,
    reject,
  ) => {
    const chunks: Buffer[] = []
    let size = 0
    // Past the limit the rest is read and dropped, so the client still gets the answer.
    req.on(
      'data',
      (chunk: Buffer) => {
        size += chunk.length

        if (size > limit) {
          chunks.length = 0
          reject(new Error(`images up to ${limit / 1024 / 1024} MB`))
        } else {
          chunks.push(chunk)
        }
      },
    )
    req.on(
      'end',
      () => resolve(Buffer.concat(chunks)),
    )
    req.on(
      'error',
      reject,
    )
  })
}

export function readBody({ req }: { req: IncomingMessage }): Promise<unknown> {
  return new Promise((
    resolve,
    reject,
  ) => {
    let text = ''
    req.setEncoding('utf8')
    req.on(
      'data',
      (chunk: string) => {
        text += chunk

        if (text.length > MAX_BODY) {
          reject(new TitanError({
            message: 'request too large',
            code: 'VALIDATION_ERROR',
          }))
          req.destroy()
        }
      },
    )
    req.on(
      'end',
      () => {
        try {
          resolve(JSON.parse(text))
        } catch {
          reject(new TitanError({
            message: 'request must be JSON',
            code: 'VALIDATION_ERROR',
          }))
        }
      },
    )
    req.on(
      'error',
      reject,
    )
  })
}

export type ClientMessage = {
  type?: unknown
  id?: unknown
  name?: unknown
  args?: unknown
  scope?: unknown
  subscription?: unknown
  // A subscribing page's open cards, as page command arguments.
  page?: unknown
  // A page's batch of log lines.
  lines?: unknown
}

export function parseMessage({ text }: { text: string }): ClientMessage | undefined {
  try {
    const message = JSON.parse(text) as unknown

    return typeof message === 'object' && message !== null ? (message as ClientMessage) : undefined
  } catch {
    return undefined
  }
}

// Names the built web app: index.html links the content-hashed assets, so its
// hash changes with every rebuild. Empty when nothing is built (the Vite dev server).
const buildOf = ({ html }: { html: string }) => createHash('sha256').update(html)
  .digest('hex')
  .slice(
    0,
    12,
  )

export function buildId(): string {
  try {
    return buildOf({
      html: readFileSync(
        join(
          WEB_ROOT,
          'index.html',
        ),
        'utf8',
      ),
    })
  } catch {
    return ''
  }
}

export function reply({
  res,
  status,
  body,
}: {
  res: ServerResponse
  status: number
  body: unknown
}): void {
  res.writeHead(
    status,
    { 'content-type': 'application/json' },
  ).end(JSON.stringify(body))
}

const HASHED_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const STABLE_NAME_CACHE_CONTROL = 'public, max-age=86400'

const acceptsBrotli = ({
  acceptEncoding = '',
}: {
  acceptEncoding?: string
}) => {
  let acceptsWildcard = false

  for (const entry of acceptEncoding.split(',')) {
    const [
      coding,
      quality,
    ] = entry.trim().toLowerCase()
      .split(/\s*;\s*/)
    const weight = quality?.match(/^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)?.[1]
    const accepted = quality === undefined || Number(weight) > 0

    if (coding === 'br') {
      return accepted
    }

    if (coding === '*') {
      acceptsWildcard = accepted
    }
  }

  return acceptsWildcard
}

const compressBrotli = promisify(brotliCompress)
const LARGE_REPLY_BROTLI_QUALITY = 4

export async function replyCompressed({
  req,
  res,
  status,
  body,
}: {
  req: IncomingMessage
  res: ServerResponse
  status: number
  body: unknown
}): Promise<void> {
  res.setHeader(
    'vary',
    'accept-encoding',
  )

  if (!acceptsBrotli({ acceptEncoding: req.headers['accept-encoding'] })) {
    return reply({
      res,
      status,
      body,
    })
  }

  const compressed = await compressBrotli(
    JSON.stringify(body),
    { params: { [constants.BROTLI_PARAM_QUALITY]: LARGE_REPLY_BROTLI_QUALITY } },
  )
  res.writeHead(
    status,
    {
      'content-type': 'application/json',
      'content-encoding': 'br',
    },
  ).end(compressed)
}

const readBrotliCopy = ({ file }: { file: string }): Buffer | undefined => {
  try {
    return readFileSync(`${file}.br`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    return undefined
  }
}

// Only a Titan's page carries the token; its base points the page at its own Titan's WebSocket.
export function serveStatic({
  req,
  res,
  path,
  home,
  page,
}: {
  req: IncomingMessage
  res: ServerResponse
  path: string
  home: string
  page?: {
    token: string
    identity: string
    base: string
  }
}): void {
  const index = join(
    WEB_ROOT,
    'index.html',
  )
  const file = normalize(join(
    WEB_ROOT,
    path === '/' ? 'index.html' : path,
  ))
  const extension = extname(file)
  const servable = file.startsWith(`${WEB_ROOT}/`)
    && extension !== '.br'
    && (page !== undefined || file !== index)

  if (servable) {
    try {
      if (file === index && page) {
        const raw = readFileSync(
          index,
          'utf8',
        )
        const html = raw.replace(
          '</head>',
          `<base href="${page.base}" />\n<meta name="othrys-token" content="${page.token}" />\n<meta name="othrys-home" content="${writtenHomeNames()}" />\n<meta name="othrys-build" content="${buildOf({ html: raw })}" />\n<meta name="othrys-version" content="${runningVersion.label}" />\n<meta name="othrys-titan" content="${page.identity}" />\n<meta name="othrys-installation" content="${titanIdentity({ titanId: '' })}" />\n</head>`,
        )
        res.writeHead(
          200,
          {
            'content-type': MIME['.html'],
            'cache-control': 'no-store',
            // A drawing's frame can never leave Othrys for another site.
            'content-security-policy': "frame-src 'self'",
          },
        ).end(html)

        return
      }

      const compressed = acceptsBrotli({
        acceptEncoding: req.headers['accept-encoding'],
      }) ? readBrotliCopy({ file }) : undefined
      const body = compressed ?? readFileSync(file)
      const assetCacheControl = file.startsWith(`${WEB_ROOT}/assets/`)
        ? HASHED_ASSET_CACHE_CONTROL
        : STABLE_NAME_CACHE_CONTROL
      const cacheControl = path === NOTIFICATION_WORKER_PATH ? 'no-store' : assetCacheControl
      const headers: Record<string, string> = {
        'content-type': MIME[extension] ?? 'application/octet-stream',
        'cache-control': cacheControl,
        vary: 'accept-encoding',
      }

      if (compressed !== undefined) {
        headers['content-encoding'] = 'br'
      }

      res.writeHead(
        200,
        headers,
      ).end(body)

      return
    } catch {
      // Not a readable file; answered below.
    }
  }

  // A page served at a nested path would resolve its WebSocket there and never connect.
  if (path !== '/' && !extname(path)) {
    return void res.writeHead(
      302,
      { location: home },
    ).end()
  }

  reply({
    res,
    status: 404,
    body: {
      error: 'not found; run `pnpm run build` for the web Titan',
      code: 'NOT_FOUND',
    },
  })
}

export const bearer = ({ req }: { req: IncomingMessage }) => {
  const token = Buffer.from(localToken())
  const given = Buffer.from(req.headers.authorization?.replace(
    /^Bearer /,
    '',
  ) ?? '')

  return given.length === token.length && timingSafeEqual(
    given,
    token,
  )
}
